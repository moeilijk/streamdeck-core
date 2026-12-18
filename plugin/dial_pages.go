package plugin

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	imagedraw "image/draw"
	"image/png"
	"log"
	"strconv"
	"strings"
	"time"

	"github.com/moeilijk/streamdeck-core/graph"
	hwsensorsservice "github.com/moeilijk/streamdeck-core/service"
	"github.com/moeilijk/streamdeck-core/streamdeck"
	xdraw "golang.org/x/image/draw"
)

// A page of a Dial Carousel is a tile. The dial shows it on a context of its
// own (dialPageContext) through the handlers every tile on a key goes
// through, and the code of that tile does the rest: it polls, draws, keeps
// its thresholds and answers its Property Inspector. What the tile sends
// comes back here (the Redirect functions) and the dial puts its pages
// together from it. A new kind of tile is a page as soon as pageAction knows
// its name.

// Kinds of page, as a page stores them in Action. A Reading page stores none.
const (
	pageKindReading   = ""
	pageKindComposite = "composite"
	pageKindDerived   = "derived"
	pageKindClock     = "clock"
)

// pageAction is the action of the tile a page is.
func pageAction(page *actionSettings) string {
	switch page.Action {
	case pageKindComposite:
		return compositeAction
	case pageKindDerived:
		return derivedAction
	case pageKindClock:
		return clockAction
	}
	return readingAction
}

// pageKindOfAction is the kind a page of that action stores.
func pageKindOfAction(action string) (string, bool) {
	switch action {
	case readingAction:
		return pageKindReading, true
	case compositeAction:
		return pageKindComposite, true
	case derivedAction:
		return pageKindDerived, true
	case clockAction:
		return pageKindClock, true
	}
	return "", false
}

// dialPage is what the dial holds of the tile of a page.
type dialPage struct {
	image        []byte // the last image the tile sent
	placeholder  bool   // that image is the placeholder of a tile without data
	bringToFront bool   // a threshold that asks for it became active
}

type dialState struct {
	pages    map[string]*dialPage // by page id
	overview bool
	piError  bool // the Property Inspector was told the sources of the dial are unavailable
	// dirty: a page sent an image the dial has not shown yet. activeSent: the
	// image of the active page went out the moment it came in.
	dirty      bool
	activeSent bool
}

func (s *dialState) page(id string) *dialPage {
	if s.pages == nil {
		s.pages = map[string]*dialPage{}
	}
	pg := s.pages[id]
	if pg == nil {
		pg = &dialPage{}
		s.pages[id] = pg
	}
	return pg
}

func dialPageIndex(settings *dialActionSettings, pageID string) int {
	for i := range settings.Pages {
		if settings.Pages[i].PageID == pageID {
			return i
		}
	}
	return -1
}

// pageTileSettings is the settings of the tile of a page, as the tile reads
// them: the page itself for a Reading page, and what the page holds for
// another kind.
func pageTileSettings(page *actionSettings) *json.RawMessage {
	var raw json.RawMessage
	if page.Action == pageKindReading {
		tile := *page
		tile.PageID, tile.Tile, tile.Derived = "", nil, nil
		b, err := json.Marshal(&tile)
		if err != nil {
			b = []byte("{}")
		}
		raw = b
	} else if len(page.Tile) > 0 {
		raw = append(json.RawMessage(nil), page.Tile...)
	} else {
		raw = json.RawMessage("{}")
	}
	return &raw
}

// normalizeDialPages brings the pages of a dial to their current form: every
// page has an id of its own, a page stored from a Derived preset is a Derived
// tile, and a Reading page names the font sizes of a dial where it named
// none. It reports whether anything changed.
func normalizeDialPages(settings *dialActionSettings) bool {
	changed := false
	used := map[string]bool{}
	next := 1
	for i := range settings.Pages {
		if id := settings.Pages[i].PageID; id != "" && !used[id] {
			used[id] = true
			if n, err := strconv.Atoi(strings.TrimPrefix(id, "p")); err == nil && n >= next {
				next = n + 1
			}
		} else {
			settings.Pages[i].PageID = ""
		}
	}
	for i := range settings.Pages {
		page := &settings.Pages[i]
		if page.PageID == "" {
			page.PageID = "p" + strconv.Itoa(next)
			next++
			changed = true
		}
		if page.Derived != nil {
			tile := derivedTileOfPage(page)
			b, err := json.Marshal(&tile)
			if err == nil {
				*page = actionSettings{PageID: page.PageID, Action: pageKindDerived, Tile: b}
				changed = true
			}
		}
		if page.Action == pageKindReading {
			if page.TitleFontSize == 0 {
				page.TitleFontSize = pageSurface.titleFont
				changed = true
			}
			if page.ValueFontSize == 0 {
				page.ValueFontSize = pageSurface.valueFont
				changed = true
			}
			// A page without a scale draws on 0 to 100, as it always did.
			if page.Max <= page.Min {
				page.Min, page.Max = 0, 100
				changed = true
			}
		}
	}
	return changed
}

// derivedTileOfPage is the Derived tile a page from a Derived preset becomes:
// the formula and the slots of the preset, with the display of the page.
func derivedTileOfPage(page *actionSettings) derivedActionSettings {
	d := page.Derived
	// Only what a page from a preset showed before it was a tile: an option
	// the page carried without effect must not start to work by itself.
	t := derivedActionSettings{SlotCount: d.SlotCount, Formula: d.Formula, Slots: d.Slots, ShowTitleInGraph: page.ShowTitleInGraph}
	t.Title, t.TitleFontSize, t.ValueFontSize = page.Title, page.TitleFontSize, page.ValueFontSize
	t.Min, t.Max, t.Format, t.Divisor, t.GraphUnit = page.Min, page.Max, page.Format, page.Divisor, page.GraphUnit
	t.TitleColor, t.ForegroundColor, t.BackgroundColor = page.TitleColor, page.ForegroundColor, page.BackgroundColor
	t.HighlightColor, t.ValueTextColor = page.HighlightColor, page.ValueTextColor
	t.GraphHeightPct, t.GraphLineThickness = page.GraphHeightPct, page.GraphLineThickness
	t.TextStroke, t.TextStrokeColor = page.TextStroke, page.TextStrokeColor
	t.UpdateIntervalOverrideMs, t.SmoothingAlpha = page.UpdateIntervalOverrideMs, page.SmoothingAlpha
	t.Thresholds, t.SuppressedGlobalIDs, t.SnoozeDurations = page.Thresholds, page.SuppressedGlobalIDs, page.SnoozeDurations
	return t
}

// dialPageSensorUIDs are the sensors the tile of a page reads.
func dialPageSensorUIDs(page *actionSettings) []string {
	var uids []string
	switch page.Action {
	case pageKindReading:
		if page.SensorUID != "" {
			uids = append(uids, page.SensorUID)
		}
	case pageKindComposite:
		if cs, err := decodeCompositeSettings(pageTileSettings(page)); err == nil {
			for i := 0; i < cs.SlotCount && i < len(cs.Slots); i++ {
				if slot := &cs.Slots[i]; slot.IsValid && slot.SensorUID != "" {
					uids = append(uids, slot.SensorUID)
				}
			}
		}
	case pageKindDerived:
		if ds, err := decodeDerivedSettings(pageTileSettings(page)); err == nil {
			for _, slot := range activeDerivedSlots(ds.SlotCount, &ds.Slots) {
				if slot.IsValid && slot.SensorUID != "" {
					uids = append(uids, slot.SensorUID)
				}
			}
		}
	}
	return uids
}

// dialSensorUIDs are the sensors of all the pages of a dial.
func dialSensorUIDs(settings *dialActionSettings) []string {
	var uids []string
	for i := range settings.Pages {
		uids = append(uids, dialPageSensorUIDs(&settings.Pages[i])...)
	}
	return uids
}

// dialPageLabel is how a page is named in the list of the inspector.
func dialPageLabel(page *actionSettings) string {
	title := func(raw *json.RawMessage) string {
		var t struct {
			Title string `json:"title"`
		}
		_ = json.Unmarshal(*raw, &t)
		return strings.TrimSpace(t.Title)
	}
	switch page.Action {
	case pageKindComposite:
		if t := title(pageTileSettings(page)); t != "" {
			return t
		}
		if cs, err := decodeCompositeSettings(pageTileSettings(page)); err == nil {
			var names []string
			for i := 0; i < cs.SlotCount && i < len(cs.Slots); i++ {
				name := cs.Slots[i].Title
				if name == "" {
					name = cs.Slots[i].ReadingLabel
				}
				if name != "" {
					names = append(names, name)
				}
			}
			if len(names) > 0 {
				return "Composite: " + strings.Join(names, ", ")
			}
		}
		return "Composite"
	case pageKindDerived:
		if t := title(pageTileSettings(page)); t != "" {
			return t
		}
		if ds, err := decodeDerivedSettings(pageTileSettings(page)); err == nil {
			return "Derived: " + ds.Formula
		}
		return "Derived"
	case pageKindClock:
		return "Clock"
	}
	if page.Title != "" {
		return page.Title
	}
	if page.ReadingLabel != "" {
		return page.ReadingLabel
	}
	return "Empty page"
}

// showDialPageTile puts the tile of a page on its context, as a key that
// appears.
func (p *Plugin) showDialPageTile(dialCtx string, page *actionSettings) {
	p.pageEvents.Add(1)
	defer p.pageEvents.Add(-1)
	p.OnWillAppear(&streamdeck.EvWillAppear{
		Action:  pageAction(page),
		Event:   "willAppear",
		Context: dialPageContext(dialCtx, page.PageID),
		Payload: streamdeck.EvWillAppearPayload{Settings: pageTileSettings(page), Controller: "Keypad"},
	})
}

// hideDialPageTile takes the tile of a page away, as a key that disappears.
func (p *Plugin) hideDialPageTile(dialCtx string, page *actionSettings) {
	ctx := dialPageContext(dialCtx, page.PageID)
	p.pageEvents.Add(1)
	defer p.pageEvents.Add(-1)
	p.OnWillDisappear(&streamdeck.EvWillDisappear{EvWillAppear: streamdeck.EvWillAppear{
		Action:  pageAction(page),
		Event:   "willDisappear",
		Context: ctx,
		Payload: streamdeck.EvWillAppearPayload{Settings: pageTileSettings(page), Controller: "Keypad"},
	}})
	p.mu.Lock()
	delete(p.lastPollTime, ctx)
	delete(p.lastRenderTime, ctx)
	delete(p.smoothedValues, ctx)
	delete(p.readingPIError, ctx)
	p.mu.Unlock()
}

// syncDialPageTiles makes the tiles on the page contexts of a dial match its
// pages: a page that left or became another kind loses its tile, a page that
// came gets one. A page that stayed keeps its tile as it is, with its graph.
// cur is nil when the dial itself goes away.
func (p *Plugin) syncDialPageTiles(dialCtx string, old, cur *dialActionSettings) {
	kept := map[string]bool{}
	if old != nil {
		for i := range old.Pages {
			page := &old.Pages[i]
			stays := false
			if cur != nil {
				if j := dialPageIndex(cur, page.PageID); j >= 0 && pageAction(&cur.Pages[j]) == pageAction(page) {
					stays = true
				}
			}
			if stays {
				kept[page.PageID] = true
				continue
			}
			p.hideDialPageTile(dialCtx, page)
			p.mu.Lock()
			if state := p.dialStates[dialCtx]; state != nil {
				delete(state.pages, page.PageID)
			}
			p.mu.Unlock()
		}
	}
	if cur == nil {
		return
	}
	for i := range cur.Pages {
		if page := &cur.Pages[i]; !kept[page.PageID] {
			p.showDialPageTile(dialCtx, page)
		}
	}
}

// --- what the tile of a page sends ---

// RedirectImage takes the image of the tile of a page. The active page of a
// dial in fullscreen shows it at once.
func (p *Plugin) RedirectImage(ctx string, b []byte) bool {
	dialCtx, pageID, ok := splitDialPageContext(ctx)
	if !ok {
		return false
	}
	show := false
	p.mu.Lock()
	state := p.dialStates[dialCtx]
	settings := p.dialSettings[dialCtx]
	if state != nil && settings != nil && dialPageIndex(settings, pageID) >= 0 {
		pg := state.page(pageID)
		pg.image = b
		pg.placeholder = len(p.placeholderImage) > 0 && bytes.Equal(b, p.placeholderImage)
		state.dirty = true
		active := settings.ActiveIndex
		if !state.overview && !pg.placeholder && active >= 0 && active < len(settings.Pages) && settings.Pages[active].PageID == pageID {
			show = true
			state.activeSent = true
		}
	}
	p.mu.Unlock()
	if show {
		p.sendDialPageImage(dialCtx, pageID)
	}
	return true
}

// RedirectSettings takes the settings the tile of a page stores: they are
// part of the settings of the dial.
func (p *Plugin) RedirectSettings(ctx string, payload interface{}) bool {
	dialCtx, pageID, ok := splitDialPageContext(ctx)
	if !ok {
		return false
	}
	b, err := json.Marshal(payload)
	if err != nil {
		log.Printf("dial page settings: %v", err)
		return true
	}
	p.storeDialPageSettings(dialCtx, pageID, b)
	return true
}

// storeDialPageSettings puts the settings of the tile of a page in the
// settings of the dial and stores those. The inspector hears of a page that
// is named differently now.
func (p *Plugin) storeDialPageSettings(dialCtx, pageID string, tile []byte) {
	var stored []byte
	relabeled := false
	p.mu.Lock()
	settings := p.dialSettings[dialCtx]
	if settings != nil {
		if i := dialPageIndex(settings, pageID); i >= 0 {
			page := &settings.Pages[i]
			before := inspectorPage(page)
			if page.Action == pageKindReading {
				var s actionSettings
				if err := json.Unmarshal(tile, &s); err == nil {
					s.PageID, s.Action, s.Tile, s.Derived = pageID, pageKindReading, nil, nil
					*page = s
				}
			} else {
				page.Tile = append(json.RawMessage(nil), tile...)
			}
			relabeled = inspectorPage(page) != before
			stored, _ = json.Marshal(settings)
		}
	}
	p.mu.Unlock()
	if stored == nil {
		return
	}
	if err := p.sd.SetSettings(dialCtx, json.RawMessage(stored)); err != nil {
		log.Printf("dial page SetSettings: %v", err)
	}
	if relabeled {
		p.sendDialPagesToInspector(dialCtx)
	}
}

// RedirectTitle takes the title of the tile of a page: a page has none.
func (p *Plugin) RedirectTitle(ctx, title string) bool {
	_, _, ok := splitDialPageContext(ctx)
	return ok
}

// dialPageMessage is what goes between the inspector of a dial and the tile
// of one of its pages, in both directions, under the key "dialPage".
type dialPageMessage struct {
	PageID  string      `json:"pageId"`
	Action  string      `json:"action,omitempty"`
	Event   string      `json:"event"`
	Payload interface{} `json:"payload,omitempty"`
}

// RedirectToPropertyInspector takes what the tile of a page sends to its
// inspector: that inspector stands inside the inspector of the dial.
func (p *Plugin) RedirectToPropertyInspector(action, ctx string, payload interface{}) bool {
	dialCtx, pageID, ok := splitDialPageContext(ctx)
	if !ok {
		return false
	}
	msg := map[string]interface{}{"dialPage": dialPageMessage{PageID: pageID, Action: action, Event: "sendToPropertyInspector", Payload: payload}}
	if err := p.sd.SendToPropertyInspector(dialAction, dialCtx, msg); err != nil {
		log.Printf("dial page SendToPropertyInspector: %v", err)
	}
	return true
}

// handleDialPageMessage gives a message from the inspector of a page to the
// tile of that page, as Stream Deck gives it to a tile on a key.
func (p *Plugin) handleDialPageMessage(dialCtx string, raw *json.RawMessage) {
	var msg struct {
		PageID  string           `json:"pageId"`
		Event   string           `json:"event"`
		Payload *json.RawMessage `json:"payload"`
	}
	if err := json.Unmarshal(*raw, &msg); err != nil {
		log.Printf("dialPage unmarshal: %v", err)
		return
	}
	p.mu.RLock()
	settings := p.dialSettings[dialCtx]
	var page actionSettings
	found := false
	if settings != nil {
		if i := dialPageIndex(settings, msg.PageID); i >= 0 {
			page, found = settings.Pages[i], true
		}
	}
	p.mu.RUnlock()
	if !found {
		return
	}
	action := pageAction(&page)
	ctx := dialPageContext(dialCtx, msg.PageID)
	reply := func(event string, payload interface{}) {
		out := map[string]interface{}{"dialPage": dialPageMessage{PageID: msg.PageID, Action: action, Event: event, Payload: payload}}
		if err := p.sd.SendToPropertyInspector(dialAction, dialCtx, out); err != nil {
			log.Printf("dialPage reply: %v", err)
		}
	}
	switch msg.Event {
	case "sendToPlugin":
		if msg.Payload == nil {
			return
		}
		ev := &streamdeck.EvSendToPlugin{Action: action, Event: "sendToPlugin", Context: ctx, Payload: msg.Payload}
		var keys map[string]*json.RawMessage
		if err := json.Unmarshal(*msg.Payload, &keys); err == nil {
			if v, ok := keys["property_inspector"]; ok {
				var value string
				if json.Unmarshal(*v, &value) == nil && value == "propertyInspectorConnected" {
					p.OnPropertyInspectorConnected(ev)
				}
				return
			}
		}
		p.OnSendToPlugin(ev)
	case "setSettings":
		// An inspector that stores the settings of its tile itself (the
		// Clock): Stream Deck would store them and tell the tile.
		if msg.Payload == nil {
			return
		}
		p.storeDialPageSettings(dialCtx, msg.PageID, *msg.Payload)
		p.OnDidReceiveSettings(&streamdeck.EvDidReceiveSettings{
			Action: action, Event: "didReceiveSettings", Context: ctx,
			Payload: streamdeck.EvDidReceiveSettingsPayload{Settings: msg.Payload},
		})
	case "titleParametersDidChange":
		// The title of a key comes from the title field of Stream Deck. A
		// page has that field in the inspector of the dial.
		if msg.Payload == nil {
			return
		}
		ev := &streamdeck.EvTitleParametersDidChange{Action: action, Event: "titleParametersDidChange", Context: ctx}
		if err := json.Unmarshal(*msg.Payload, &ev.Payload); err != nil {
			log.Printf("dialPage title: %v", err)
			return
		}
		ev.Payload.Settings = pageTileSettings(&page)
		p.OnTitleParametersDidChange(ev)
	case "getSettings":
		reply("didReceiveSettings", map[string]interface{}{"settings": pageTileSettings(&page)})
	}
}

// noteThresholdActive is told that a threshold of the tile on ctx became
// active. On a page of a dial a threshold can ask for that page to come to
// the front.
func (p *Plugin) noteThresholdActive(ctx string, t *Threshold) {
	if t == nil || !t.BringToFront {
		return
	}
	dialCtx, pageID, ok := splitDialPageContext(ctx)
	if !ok {
		return
	}
	p.mu.Lock()
	if state := p.dialStates[dialCtx]; state != nil {
		state.page(pageID).bringToFront = true
	}
	p.mu.Unlock()
}

// --- the dial itself ---

// dialPageNotice is what the dial shows in place of a page that has nothing
// to show. Empty when the page shows its own image.
func (p *Plugin) dialPageNotice(page *actionSettings, pg *dialPage) (title, value string) {
	short := productInfo.Short + " Dial"
	if page.Action == pageKindClock {
		return "", ""
	}
	if page.Action == pageKindReading && !page.IsValid {
		return short, "Page empty"
	}
	if pg != nil && len(pg.image) > 0 && !pg.placeholder {
		return "", ""
	}
	uids := dialPageSensorUIDs(page)
	if len(uids) == 0 {
		return short, "Page empty"
	}
	if !p.tileSourcesForUIDs(uids).available {
		if sourceID, _ := hwsensorsservice.SplitSensorUID(uids[0]); sourceID != hwsensorsservice.LocalSourceID {
			return short, "Source unavailable"
		}
		return short, productInfo.Short + " unavailable"
	}
	if pg == nil || len(pg.image) == 0 {
		return "", "" // the tile has not drawn yet
	}
	return short, "Reading missing"
}

// dialPageGraph is the graph of the tile of a page, for a tile that shows
// one value over a graph. nil for the others.
func (p *Plugin) dialPageGraph(dialCtx string, page *actionSettings) *graph.Graph {
	ctx := dialPageContext(dialCtx, page.PageID)
	p.mu.RLock()
	defer p.mu.RUnlock()
	switch page.Action {
	case pageKindReading:
		return p.graphs[ctx]
	case pageKindDerived:
		if state := p.derivedStates[ctx]; state != nil {
			return state.graph
		}
	}
	return nil
}

// dialPageSlotGraphs are the graphs of the slots of a Composite page that
// draw one, in the order of the slots.
func (p *Plugin) dialPageSlotGraphs(dialCtx string, page *actionSettings) []*graph.Graph {
	if page.Action != pageKindComposite {
		return nil
	}
	ctx := dialPageContext(dialCtx, page.PageID)
	p.mu.RLock()
	defer p.mu.RUnlock()
	settings, state := p.compositeSettings[ctx], p.compositeStates[ctx]
	if settings == nil || state == nil {
		return nil
	}
	var graphs []*graph.Graph
	for i := 0; i < settings.SlotCount && i < len(settings.Slots); i++ {
		if g := state.graphs[i]; g != nil && compositeModeHasGraph(effectiveCompositeSlotMode(settings.Mode, settings.Slots[i].Mode)) {
			graphs = append(graphs, g)
		}
	}
	return graphs
}

func (p *Plugin) dialPageImage(dialCtx, pageID string) []byte {
	p.mu.RLock()
	defer p.mu.RUnlock()
	if state := p.dialStates[dialCtx]; state != nil {
		if pg := state.pages[pageID]; pg != nil && !pg.placeholder {
			return pg.image
		}
	}
	return nil
}

// dialFullscreenImage is the fullscreen view of a page: the image of its
// tile, with the separators and the indicator of the dial. nil while the
// tile has no image.
func (p *Plugin) dialFullscreenImage(dialCtx, pageID string) []byte {
	p.mu.RLock()
	settings := p.dialSettings[dialCtx]
	var cp dialActionSettings
	if settings != nil {
		cp = *settings
	}
	p.mu.RUnlock()
	b := p.dialPageImage(dialCtx, pageID)
	if settings == nil || len(b) == 0 {
		return nil
	}
	b, err := decorateDialImage(b, cp.ActiveIndex, len(cp.Pages), dialIndicatorFullscreen(&cp), dialIndicatorStyle(&cp), dialSeparatorWidth(&cp), dialSeparatorColor(&cp), dialIndicatorColor(&cp), dialIndicatorSize(&cp))
	if err != nil {
		log.Printf("dial decorate: %v", err)
		return nil
	}
	return b
}

// sendDialPageImage shows the image of a page as the fullscreen view.
func (p *Plugin) sendDialPageImage(dialCtx, pageID string) {
	if b := p.dialFullscreenImage(dialCtx, pageID); len(b) > 0 {
		p.sendDialCanvas(dialCtx, b)
	}
}

// updateDialFeedback puts on the dial what its pages show now. force sends
// the view even when no page drew since the last time.
func (p *Plugin) updateDialFeedback(ctx string) {
	p.refreshDial(ctx, true)
}

func (p *Plugin) refreshDial(ctx string, force bool) {
	p.mu.RLock()
	settings := p.dialSettings[ctx]
	state := p.dialStates[ctx]
	p.mu.RUnlock()
	if settings == nil || state == nil {
		return
	}
	// The inspector shows the error while no page has a source that answers.
	uids := dialSensorUIDs(settings)
	p.syncTilePIError(dialAction, ctx, &state.piError, len(uids) > 0 && !p.tileSourcesForUIDs(uids).available, uids)
	if len(settings.Pages) == 0 {
		p.showDialMessage(ctx, productInfo.Short+" Dial", "Configure pages")
		return
	}

	p.mu.Lock()
	if settings.ActiveIndex < 0 || settings.ActiveIndex >= len(settings.Pages) {
		settings.ActiveIndex = wrapDialIndex(settings.ActiveIndex, 0, len(settings.Pages))
	}
	// A page whose alarm just fired (with bring-to-front) becomes the active page.
	moved := false
	for i := range settings.Pages {
		pg := state.pages[settings.Pages[i].PageID]
		if pg == nil || !pg.bringToFront {
			continue
		}
		pg.bringToFront = false
		if !moved && i != settings.ActiveIndex {
			settings.ActiveIndex = i
			moved = true
		}
	}
	dirty, activeSent := state.dirty, state.activeSent
	state.dirty, state.activeSent = false, false
	overview := state.overview
	active := settings.Pages[settings.ActiveIndex]
	activePage := state.pages[active.PageID]
	var stored []byte
	if moved {
		stored, _ = json.Marshal(settings)
	}
	p.mu.Unlock()
	if stored != nil {
		_ = p.sd.SetSettings(ctx, json.RawMessage(stored))
		p.sendDialPagesToInspector(ctx)
		force = true
	}

	if overview {
		if !dirty && !force {
			return
		}
		var b []byte
		var err error
		if dialOverviewStyle(settings) == "stacked" {
			b, err = p.renderDialStacked(ctx, settings)
		} else {
			b, err = p.renderDialOverview(ctx, settings)
		}
		if err != nil {
			log.Printf("dial overview encode: %v", err)
			return
		}
		if len(b) > 0 {
			p.sendDialCanvas(ctx, b)
		}
		return
	}
	if title, value := p.dialPageNotice(&active, activePage); value != "" {
		p.showDialMessage(ctx, title, value)
		return
	}
	if force || (dirty && !activeSent) {
		p.sendDialPageImage(ctx, active.PageID)
	}
}

// renderDialOverview draws the carousel: the image of the pages around the
// active one, each in a card.
func (p *Plugin) renderDialOverview(ctx string, settings *dialActionSettings) ([]byte, error) {
	canvas := image.NewRGBA(image.Rect(0, 0, dialWidth, dialHeight))
	fillRect(canvas, canvas.Bounds(), color.RGBA{5, 8, 11, 255})

	indices := dialOverviewIndices(settings.ActiveIndex, len(settings.Pages), dialOverviewCap(settings))
	if len(indices) == 0 {
		return nil, nil
	}
	rects := dialOverviewRects(len(indices))
	for slot, pageIndex := range indices {
		if pageIndex < 0 || pageIndex >= len(settings.Pages) {
			continue
		}
		card := rects[slot]
		fillRect(canvas, card, color.RGBA{14, 18, 24, 255})
		if b := p.dialPageImage(ctx, settings.Pages[pageIndex].PageID); len(b) > 0 {
			src, err := png.Decode(bytes.NewReader(b))
			if err != nil {
				return nil, err
			}
			inner := card.Inset(3)
			xdraw.CatmullRom.Scale(canvas, inner, src, centeredAspectCrop(src.Bounds(), inner), xdraw.Over, nil)
		}
		if pageIndex == settings.ActiveIndex {
			strokeRect(canvas, card, color.RGBA{0, 150, 255, 255}, 2)
		} else {
			strokeRect(canvas, card, color.RGBA{40, 50, 62, 255}, 1)
		}
	}

	drawDialEdgeSeparators(canvas, dialSeparatorWidth(settings), dialSeparatorColor(settings))
	drawDialPageIndicator(canvas, settings.ActiveIndex, len(settings.Pages), dialIndicatorStyle(settings), dialIndicatorColor(settings), dialIndicatorSize(settings))

	var buf bytes.Buffer
	if err := graph.WritePNG(&buf, canvas); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// finishDialStrip dims a strip that is not the active one and frames it.
func finishDialStrip(canvas *image.RGBA, rect image.Rectangle, active bool) {
	if !active {
		imagedraw.Draw(canvas, rect, &image.Uniform{C: color.RGBA{0, 0, 0, 70}}, image.Point{}, imagedraw.Over)
		strokeRect(canvas, rect, color.RGBA{40, 50, 62, 255}, 1)
		return
	}
	strokeRect(canvas, rect, color.RGBA{0, 150, 255, 255}, 2)
}

// drawDialStripImage draws the image of a page in a strip of the stacked
// overview, whole and in its own proportions, for a tile that has no single
// title and value to make a strip of.
func drawDialStripImage(canvas *image.RGBA, rect image.Rectangle, b []byte, active bool) {
	fillRect(canvas, rect, color.RGBA{14, 18, 24, 255})
	if len(b) > 0 {
		if src, err := png.Decode(bytes.NewReader(b)); err == nil {
			inner := rect.Inset(1)
			sb := src.Bounds()
			w := inner.Dy() * sb.Dx() / sb.Dy()
			if w > inner.Dx() {
				w = inner.Dx()
			}
			x := inner.Min.X + (inner.Dx()-w)/2
			xdraw.CatmullRom.Scale(canvas, image.Rect(x, inner.Min.Y, x+w, inner.Max.Y), src, sb, xdraw.Over, nil)
		}
	}
	finishDialStrip(canvas, rect, active)
}

// drawDialStripSummary draws a strip from a title and a value, as the strip
// of a reading without its graph.
func drawDialStripSummary(canvas *image.RGBA, rect image.Rectangle, title, value string, active bool, graphs ...*graph.Graph) {
	fillRect(canvas, rect, color.RGBA{14, 18, 24, 255})
	inner := rect.Inset(1)
	// The graphs of the tile behind its texts, the first one at the back.
	for _, g := range graphs {
		drawDialSparkline(canvas, inner, g)
	}
	stroke := color.RGBA{0, 0, 0, 220}
	drawDialStripText(canvas, inner, title, 10, color.RGBA{200, 206, 214, 255}, stroke, inner.Min.Y+11)
	drawDialStripText(canvas, inner, value, 15, color.RGBA{255, 255, 255, 255}, stroke, inner.Max.Y-5)
	finishDialStrip(canvas, rect, active)
}

// dialPageSummary is a page in two short texts, for a tile that has no single
// graph and can say what it shows that way: the clock with its day and time,
// a Composite with the names and the values of its slots.
func (p *Plugin) dialPageSummary(dialCtx string, page *actionSettings, now time.Time) (title, value string, ok bool) {
	if page.Action == pageKindComposite {
		ctx := dialPageContext(dialCtx, page.PageID)
		p.mu.RLock()
		defer p.mu.RUnlock()
		settings, state := p.compositeSettings[ctx], p.compositeStates[ctx]
		if settings == nil || state == nil {
			return "", "", false
		}
		var names, values []string
		for i := 0; i < settings.SlotCount && i < len(settings.Slots); i++ {
			slot := &settings.Slots[i]
			if !slot.IsValid {
				continue
			}
			name := slot.Title
			if name == "" {
				name = slot.ReadingLabel
			}
			names = append(names, name)
			values = append(values, state.lastTexts[i])
		}
		if len(names) == 0 {
			return "", "", false
		}
		return strings.Join(names, " · "), strings.Join(values, "  "), true
	}
	if page.Action != pageKindClock {
		return "", "", false
	}
	p.mu.RLock()
	state := p.clockContexts[dialPageContext(dialCtx, page.PageID)]
	var settings clockSettings
	if state != nil {
		settings = state.settings
	}
	p.mu.RUnlock()
	weekday, date := clockCalendar(now, settings)
	text, suffix := clockTimeText(now, settings)
	return weekday + " " + date + suffix, text, true
}

// renderDialStacked renders the vertically-scrolling stacked overview: full-width
// strips with the active page dominant in the centre and a dimmed peek of the
// previous/next page above and below, plus the vertical page indicator on the
// left.
func (p *Plugin) renderDialStacked(ctx string, settings *dialActionSettings) ([]byte, error) {
	canvas := image.NewRGBA(image.Rect(0, 0, dialWidth, dialHeight))
	fillRect(canvas, canvas.Bounds(), color.RGBA{5, 8, 11, 255})

	count := len(settings.Pages)
	if count == 0 {
		return nil, nil
	}
	indices, activeSlot, rects := dialStackedLayout(settings.ActiveIndex, count, dialStackedGutter(dialIndicatorSize(settings)), dialOverviewCap(settings))
	for slot, pageIndex := range indices {
		if pageIndex < 0 || pageIndex >= count {
			continue
		}
		page := &settings.Pages[pageIndex]
		if g := p.dialPageGraph(ctx, page); g != nil {
			drawDialStrip(canvas, rects[slot], g, slot == activeSlot)
		} else if title, value, ok := p.dialPageSummary(ctx, page, time.Now()); ok {
			drawDialStripSummary(canvas, rects[slot], title, value, slot == activeSlot, p.dialPageSlotGraphs(ctx, page)...)
		} else if page.Action != pageKindClock && len(dialPageSensorUIDs(page)) == 0 {
			// A page that is not set up yet says so under its name.
			drawDialStripSummary(canvas, rects[slot], dialPageLabel(page), "Page empty", slot == activeSlot)
		} else {
			drawDialStripImage(canvas, rects[slot], p.dialPageImage(ctx, page.PageID), slot == activeSlot)
		}
	}
	drawDialVerticalPageIndicator(canvas, settings.ActiveIndex, count, dialIndicatorStyle(settings), dialIndicatorColor(settings), dialIndicatorSize(settings))

	var buf bytes.Buffer
	if err := graph.WritePNG(&buf, canvas); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func (p *Plugin) handleDialWillAppear(event *streamdeck.EvWillAppear) {
	settings, err := decodeDialSettings(event.Payload.Settings)
	if err != nil {
		log.Printf("dial settings unmarshal: %v", err)
	}
	changed := normalizeDialPages(&settings)
	state := &dialState{pages: map[string]*dialPage{}, overview: dialDefaultOverview(&settings)}
	p.mu.Lock()
	old := p.dialSettings[event.Context]
	p.dialSettings[event.Context] = &settings
	p.dialStates[event.Context] = state
	p.mu.Unlock()
	// Settings stored in an older format are written back converted, so
	// the inspector reads the current format.
	if _, converted := product.ConvertStoredSources(event.Payload.Settings); converted || changed {
		if err := p.sd.SetSettings(event.Context, &settings); err != nil {
			log.Printf("dial willAppear SetSettings converted: %v\n", err)
		}
	}
	if err := p.sd.SetFeedbackLayout(event.Context, "$A0"); err != nil {
		log.Printf("dial setFeedbackLayout: %v", err)
	}
	// A dial that appears again shows its pages anew.
	if old != nil {
		p.syncDialPageTiles(event.Context, old, &dialActionSettings{})
	}
	p.syncDialPageTiles(event.Context, nil, &settings)
	p.updateDialFeedback(event.Context)
}

func (p *Plugin) handleDialWillDisappear(event *streamdeck.EvWillDisappear) {
	p.mu.Lock()
	old := p.dialSettings[event.Context]
	p.mu.Unlock()
	if old != nil {
		p.syncDialPageTiles(event.Context, old, nil)
	}
	p.mu.Lock()
	delete(p.dialSettings, event.Context)
	delete(p.dialStates, event.Context)
	p.mu.Unlock()
}

// dialInspectorPage is a page as the inspector of the dial lists it.
type dialInspectorPage struct {
	PageID string `json:"pageId"`
	Kind   string `json:"kind"`
	Label  string `json:"label"`
	// The reading of a Reading page, so the inspector does not offer to add
	// it a second time.
	SensorUID string `json:"sensorUid,omitempty"`
	ReadingID string `json:"readingId,omitempty"`
	// The title of the tile of the page, for the title fields: a key has
	// those in Stream Deck itself. HasTitle is false for a kind of tile that
	// takes no title from there.
	HasTitle   bool   `json:"hasTitle"`
	Title      string `json:"title"`
	ShowTitle  bool   `json:"showTitle"`
	TitleColor string `json:"titleColor"`
}

// inspectorPage is a page as the inspector of the dial lists it.
func inspectorPage(page *actionSettings) dialInspectorPage {
	out := dialInspectorPage{PageID: page.PageID, Kind: page.Action, Label: dialPageLabel(page)}
	switch page.Action {
	case pageKindReading:
		out.SensorUID = page.SensorUID
		if page.SensorUID != "" {
			out.ReadingID = strconv.FormatInt(int64(page.ReadingID), 10)
		}
		out.HasTitle = true
		out.Title = page.Title
		out.ShowTitle = page.ShowTitleInGraph == nil || *page.ShowTitleInGraph
		out.TitleColor = page.TitleColor
	case pageKindDerived:
		if ds, err := decodeDerivedSettingsOn(pageTileSettings(page), pageSurface); err == nil {
			out.HasTitle = true
			out.Title = ds.Title
			out.ShowTitle = ds.ShowTitleInGraph == nil || *ds.ShowTitleInGraph
			out.TitleColor = ds.TitleColor
		}
	}
	return out
}

// dialInspectorSettings is the settings of a dial as its inspector gets
// them: the pages with their id, kind and name. What a page holds is the
// business of the inspector of its tile.
func dialInspectorSettings(settings *dialActionSettings) map[string]interface{} {
	pages := make([]dialInspectorPage, len(settings.Pages))
	for i := range settings.Pages {
		pages[i] = inspectorPage(&settings.Pages[i])
	}
	b, _ := json.Marshal(settings)
	var out map[string]interface{}
	_ = json.Unmarshal(b, &out)
	if out == nil {
		out = map[string]interface{}{}
	}
	out["pages"] = pages
	// The sensors of all pages, for "Tile source".
	out["sensorUids"] = dialSensorUIDs(settings)
	return out
}

// sendDialPagesToInspector tells the inspector of a dial how its pages stand.
func (p *Plugin) sendDialPagesToInspector(ctx string) {
	p.mu.RLock()
	settings := p.dialSettings[ctx]
	var payload map[string]interface{}
	if settings != nil {
		payload = dialInspectorSettings(settings)
	}
	p.mu.RUnlock()
	if payload == nil {
		return
	}
	if err := p.sd.SendToPropertyInspector(dialAction, ctx, map[string]interface{}{"dialSettings": payload}); err != nil {
		log.Printf("dial pages to inspector: %v", err)
	}
}

func (p *Plugin) handleDialPropertyInspectorConnected(event *streamdeck.EvSendToPlugin) {
	p.mu.RLock()
	settings := p.dialSettings[event.Context]
	state := p.dialStates[event.Context]
	var settingsCopy dialActionSettings
	if settings != nil {
		settingsCopy = *settings
	}
	p.mu.RUnlock()

	uids := dialSensorUIDs(&settingsCopy)
	sensors, err := p.sensors()
	if err != nil {
		log.Printf("dial PI sensors: %v", err)
		go p.restartSourcesOf(uids...)
	}
	var piError *bool
	if state != nil {
		piError = &state.piError
	}
	// A dial without a sensor on any page (no pages, or clocks alone) has no
	// source that can be out.
	if len(uids) > 0 || err != nil {
		if !p.openTilePI(event.Action, event.Context, piError, uids, err) {
			return
		}
	}
	_ = p.sd.SendToPropertyInspector(event.Action, event.Context, map[string]interface{}{"error": false, "message": "show_ui"})
	catalogSettings := actionSettings{}
	if err := p.sendCatalogToPropertyInspector(event.Action, event.Context, &catalogSettings, sensors); err != nil {
		log.Printf("dial PI catalog: %v", err)
	}
	// The presets of the Derived inspector, for the pages a dial can make of
	// them. An empty list when none is saved.
	p.mu.RLock()
	presets := json.RawMessage("[]")
	if len(p.globalSettings.DerivedPresets) > 0 {
		presets = append(json.RawMessage(nil), p.globalSettings.DerivedPresets...)
	}
	p.mu.RUnlock()
	_ = p.sd.SendToPropertyInspector(event.Action, event.Context, map[string]interface{}{"derivedPresets": presets})
	p.sendDialPagesToInspector(event.Context)
}

// dialPagesFromInspector are the pages a dial gets from its inspector. A
// page the dial has keeps what the dial holds of it: the inspector names it
// by its id, and its content is the business of its tile. A page without an
// id the dial knows is new.
func dialPagesFromInspector(old *dialActionSettings, sent []actionSettings) []actionSettings {
	pages := make([]actionSettings, 0, len(sent))
	seen := map[string]bool{}
	for i := range sent {
		page := sent[i]
		if old != nil && page.PageID != "" && !seen[page.PageID] {
			if j := dialPageIndex(old, page.PageID); j >= 0 {
				seen[page.PageID] = true
				pages = append(pages, old.Pages[j])
				continue
			}
		}
		page.PageID = ""
		pages = append(pages, page)
	}
	return pages
}

func (p *Plugin) handleDialSendToPlugin(event *streamdeck.EvSendToPlugin, payload map[string]*json.RawMessage) bool {
	if event.Action != dialAction {
		return false
	}
	if raw, ok := payload["dialPage"]; ok && raw != nil {
		p.handleDialPageMessage(event.Context, raw)
		return true
	}
	if raw, ok := payload["dialSetSettings"]; ok {
		var settings dialActionSettings
		if err := json.Unmarshal(*raw, &settings); err != nil {
			log.Printf("dialSetSettings unmarshal: %v", err)
			return true
		}
		p.mu.Lock()
		oldSettings := p.dialSettings[event.Context]
		oldState := p.dialStates[event.Context]
		var before dialActionSettings
		if oldSettings != nil {
			before = *oldSettings
			before.Pages = append([]actionSettings(nil), oldSettings.Pages...)
		}
		p.mu.Unlock()

		// The page that was active stays active when it is still there.
		activeID := ""
		if settings.ActiveIndex >= 0 && settings.ActiveIndex < len(settings.Pages) {
			activeID = settings.Pages[settings.ActiveIndex].PageID
		}
		settings.Pages = dialPagesFromInspector(&before, settings.Pages)
		if len(settings.Pages) > 0 {
			settings.ActiveIndex = wrapDialIndex(settings.ActiveIndex, 0, len(settings.Pages))
		} else {
			settings.ActiveIndex = 0
		}
		if activeID != "" {
			if i := dialPageIndex(&settings, activeID); i >= 0 {
				settings.ActiveIndex = i
			}
		}
		// A new Reading page without a scale gets the one its reading suggests,
		// as a Reading tile does.
		p.deriveDialPageScales(&settings)
		normalizeDialPages(&settings)

		p.mu.Lock()
		state := oldState
		if state == nil {
			state = &dialState{pages: map[string]*dialPage{}}
		}
		if oldSettings == nil || oldSettings.DefaultView != settings.DefaultView {
			state.overview = dialDefaultOverview(&settings)
		}
		p.dialSettings[event.Context] = &settings
		p.dialStates[event.Context] = state
		p.mu.Unlock()

		if err := p.sd.SetSettings(event.Context, &settings); err != nil {
			log.Printf("dialSetSettings SetSettings: %v", err)
		}
		p.syncDialPageTiles(event.Context, &before, &settings)
		p.sendDialPagesToInspector(event.Context)
		p.updateDialFeedback(event.Context)
		return true
	}
	if _, ok := payload["requestDialCatalog"]; ok {
		p.handleDialPropertyInspectorConnected(event)
		return true
	}
	return true
}

// OnTouchTap is a press on the tile of the active page: what a key press
// does on that tile, a tap does on the page.
func (p *Plugin) OnTouchTap(event *streamdeck.EvTouchTap) {
	if event.Action != dialAction || event.Payload.Controller != "Encoder" {
		return
	}
	p.mu.RLock()
	settings := p.dialSettings[event.Context]
	var page actionSettings
	ok := false
	if settings != nil && settings.ActiveIndex >= 0 && settings.ActiveIndex < len(settings.Pages) {
		page, ok = settings.Pages[settings.ActiveIndex], true
	}
	p.mu.RUnlock()
	if !ok {
		return
	}
	p.OnKeyDown(&streamdeck.EvKeyDown{
		Action:  pageAction(&page),
		Event:   "keyDown",
		Context: dialPageContext(event.Context, page.PageID),
		Payload: streamdeck.EvKeyDownPayload{Settings: pageTileSettings(&page), Controller: "Keypad"},
	})
	p.updateDialFeedback(event.Context)
}

// renderDialPageTiles draws the tile of every page once, as a tick of the
// plugin does.
func (p *Plugin) renderDialPageTiles(dialCtx string) {
	p.mu.RLock()
	var pages []actionSettings
	if settings := p.dialSettings[dialCtx]; settings != nil {
		pages = append(pages, settings.Pages...)
	}
	p.mu.RUnlock()
	for i := range pages {
		ctx := dialPageContext(dialCtx, pages[i].PageID)
		switch pages[i].Action {
		case pageKindReading:
			p.refreshAction(readingAction, ctx)
		case pageKindComposite:
			p.updateCompositeTile(ctx)
		case pageKindDerived:
			p.updateDerivedTile(ctx)
		}
	}
}

// settingsChanged tells the product that tile settings can have changed, so
// it looks at them again. While the plugin shows or hides the tiles of the
// pages of a dial it waits: the handler of the dial tells it once.
func (p *Plugin) settingsChanged() {
	if p.pageEvents.Load() > 0 {
		return
	}
	product.SettingsChanged(p)
}

package plugin

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/moeilijk/streamdeck-core/graph"
	hwsensorsservice "github.com/moeilijk/streamdeck-core/service"
	"github.com/moeilijk/streamdeck-core/streamdeck"
)

// readyForPages gives a test plugin what a dial with pages needs: the maps of
// every kind of tile, an action manager and a Stream Deck that records.
func readyForPages(t *testing.T, p *Plugin) *Plugin {
	t.Helper()
	if p.sd == nil {
		p.sd = newSDRecorder(t).sd
	}
	p.sd.SetRedirect(p)
	if p.am == nil {
		p.am = newActionManager(time.Second)
	}
	if p.graphs == nil {
		p.graphs = map[string]*graph.Graph{}
	}
	if p.lastPollTime == nil {
		p.lastPollTime = map[string]uint64{}
	}
	if p.lastRenderTime == nil {
		p.lastRenderTime = map[string]time.Time{}
	}
	if p.smoothedValues == nil {
		p.smoothedValues = map[string]float64{}
	}
	if p.divisorCache == nil {
		p.divisorCache = map[string]divisorCacheEntry{}
	}
	if p.readingPIError == nil {
		p.readingPIError = map[string]bool{}
	}
	if p.thresholdDirty == nil {
		p.thresholdDirty = map[string]bool{}
	}
	if p.thresholdStates == nil {
		p.thresholdStates = map[string]map[string]*thresholdRuntimeState{}
	}
	if p.thresholdSnoozes == nil {
		p.thresholdSnoozes = map[string]*thresholdSnoozeState{}
	}
	if p.compositeSettings == nil {
		p.compositeSettings = map[string]*compositeActionSettings{}
		p.compositeStates = map[string]*compositeState{}
	}
	if p.derivedSettings == nil {
		p.derivedSettings = map[string]*derivedActionSettings{}
		p.derivedStates = map[string]*derivedState{}
	}
	if p.dialSettings == nil {
		p.dialSettings = map[string]*dialActionSettings{}
		p.dialStates = map[string]*dialState{}
	}
	if p.pollTimeCacheTTL == 0 {
		p.pollTimeCacheTTL = time.Second
	}
	return p
}

// showDial puts a dial with these settings on ctx, as Stream Deck does when
// the dial appears, and returns the settings the plugin holds for it.
func showDial(t *testing.T, p *Plugin, ctx string, settings dialActionSettings) *dialActionSettings {
	t.Helper()
	readyForPages(t, p)
	b, err := json.Marshal(&settings)
	if err != nil {
		t.Fatal(err)
	}
	raw := json.RawMessage(b)
	p.handleDialWillAppear(&streamdeck.EvWillAppear{
		Action: dialAction, Context: ctx,
		Payload: streamdeck.EvWillAppearPayload{Settings: &raw, Controller: "Encoder"},
	})
	return p.dialSettings[ctx]
}

// tickDial is one tick of the plugin for a dial: its pages draw, then the
// dial shows what they drew.
func tickDial(p *Plugin, ctx string) {
	p.invalidateSourceCache()
	p.renderDialPageTiles(ctx)
	p.refreshDial(ctx, false)
}

// dialNotice is what the dial shows in place of its active page, "" when the
// page shows its own image.
func dialNotice(p *Plugin, ctx string) string {
	settings := p.dialSettings[ctx]
	page := &settings.Pages[settings.ActiveIndex]
	_, value := p.dialPageNotice(page, p.dialStates[ctx].pages[page.PageID])
	return value
}

func pageImage(t *testing.T, p *Plugin, ctx string, index int) image.Image {
	t.Helper()
	b := p.dialFullscreenImage(ctx, p.dialSettings[ctx].Pages[index].PageID)
	if len(b) == 0 {
		t.Fatalf("page %d has no image (%q)", index, dialNotice(p, ctx))
	}
	im, err := png.Decode(bytes.NewReader(b))
	if err != nil {
		t.Fatalf("decode page image: %v", err)
	}
	return im
}

func differingPixels(a, b image.Image) int {
	if a.Bounds() != b.Bounds() {
		return -1
	}
	n := 0
	r := a.Bounds()
	for y := r.Min.Y; y < r.Max.Y; y++ {
		for x := r.Min.X; x < r.Max.X; x++ {
			if color.RGBAModel.Convert(a.At(x, y)) != color.RGBAModel.Convert(b.At(x, y)) {
				n++
			}
		}
	}
	return n
}

// valuePlugin is a plugin on valueHW: every sensor has the readings 1 (20 %),
// 2 (60 %) and 3 (2048 KB/s).
func valuePlugin(t *testing.T) (*Plugin, *valueHW) {
	t.Helper()
	useRepoFont(t)
	f := newTileFixture(t)
	hw := &valueHW{pollTime: uint64(time.Now().UnixNano())}
	f.p.backend = &testBackend{hw: hw}
	return readyForPages(t, f.p), hw
}

func derivedPage(t *testing.T, tile derivedActionSettings) actionSettings {
	t.Helper()
	b, err := json.Marshal(&tile)
	if err != nil {
		t.Fatal(err)
	}
	return actionSettings{Action: pageKindDerived, Tile: b}
}

func TestDialPageContext(t *testing.T) {
	ctx := dialPageContext("abc", "p2")
	if ctx != "abc|dial|page|p2" {
		t.Errorf("dialPageContext = %q, want abc|dial|page|p2", ctx)
	}
	dial, id, ok := splitDialPageContext(ctx)
	if !ok || dial != "abc" || id != "p2" {
		t.Errorf("splitDialPageContext(%q) = %q, %q, %v", ctx, dial, id, ok)
	}
	if _, _, ok := splitDialPageContext("abc"); ok {
		t.Errorf("the context of a key is taken for a page")
	}
	if surfaceOf(ctx) != pageSurface || surfaceOf("abc") != keySurface {
		t.Errorf("a page draws on the page surface and a key on the key surface")
	}
}

// Every page has an id of its own that stays with it, so the context of its
// tile does not change when pages move.
func TestDialPagesGetAnIDOfTheirOwn(t *testing.T) {
	settings := dialActionSettings{Pages: []actionSettings{{SensorUID: "/a"}, {SensorUID: "/b", PageID: "p7"}, {SensorUID: "/c", PageID: "p7"}}}
	if !normalizeDialPages(&settings) {
		t.Fatal("pages without an id were left as they are")
	}
	ids := map[string]bool{}
	for _, page := range settings.Pages {
		if page.PageID == "" || ids[page.PageID] {
			t.Fatalf("page ids %q, %q, %q: empty or double", settings.Pages[0].PageID, settings.Pages[1].PageID, settings.Pages[2].PageID)
		}
		ids[page.PageID] = true
	}
	if settings.Pages[1].PageID != "p7" {
		t.Fatalf("the page that had p7 is now %q", settings.Pages[1].PageID)
	}
	if normalizeDialPages(&settings) {
		t.Fatal("pages that are in order were changed again")
	}
}

// A Reading page looks as it did when the dial drew its pages itself. The
// images in testdata were drawn by that code, after three readings.
func TestReadingPageLooksAsBefore(t *testing.T) {
	no := false
	pages := map[string]actionSettings{
		"default":    {valueOptions: valueOptions{Min: 0, Max: 100}, SensorUID: localUID, ReadingID: 1, IsValid: true},
		"titled":     {valueOptions: valueOptions{Min: 0, Max: 100, Title: "Load", TitleFontSize: 11, ValueFontSize: 22}, SensorUID: localUID, ReadingID: 2, IsValid: true},
		"colors":     {valueOptions: valueOptions{Min: 0, Max: 100, ForegroundColor: "#003f73", HighlightColor: "#00a2ff", BackgroundColor: "#101010", TitleColor: "#ffcc00", ValueTextColor: "#00ff00", GraphHeightPct: 50, GraphLineThickness: 3, TextStroke: true, TextStrokeColor: "#000000"}, SensorUID: localUID, ReadingID: 2, IsValid: true},
		"textmode":   {valueOptions: valueOptions{Min: 0, Max: 100, Format: "%.1f", Divisor: "2"}, SensorUID: localUID, ReadingID: 1, IsValid: true, GraphMode: "text"},
		"graphmode":  {valueOptions: valueOptions{Min: 0, Max: 100}, SensorUID: localUID, ReadingID: 1, IsValid: true, GraphMode: "graph"},
		"throughput": {valueOptions: valueOptions{Min: 0, Max: 10, GraphUnit: "MB"}, SensorUID: localUID, ReadingID: 3, IsValid: true},
		"notitle":    {valueOptions: valueOptions{Min: 0, Max: 100}, SensorUID: localUID, ReadingID: 1, IsValid: true, ShowTitleInGraph: &no},
	}
	for name, page := range pages {
		t.Run(name, func(t *testing.T) {
			p, hw := valuePlugin(t)
			showDial(t, p, "dl", dialActionSettings{Pages: []actionSettings{page}})
			for i := 0; i < 3; i++ {
				hw.pollTime++
				tickDial(p, "dl")
			}
			got := pageImage(t, p, "dl", 0)
			f, err := os.Open(filepath.Join("testdata", "dial_page_"+name+".png"))
			if err != nil {
				t.Fatal(err)
			}
			defer f.Close()
			want, err := png.Decode(f)
			if err != nil {
				t.Fatal(err)
			}
			if n := differingPixels(got, want); n != 0 {
				if dump := os.Getenv("SDPLUGIN_DUMP_DIAL"); dump != "" {
					_ = os.WriteFile(filepath.Join(dump, "got_"+name+".png"), p.dialFullscreenImage("dl", p.dialSettings["dl"].Pages[0].PageID), 0o644)
				}
				t.Fatalf("%d pixels differ from the page as the dial drew it before", n)
			}
		})
	}
}

// The fullscreen view draws the indicator only when the dial asks for it,
// and then only in the gutter on the left.
func TestFullscreenIndicatorOnlyWhenEnabled(t *testing.T) {
	render := func(fullscreenIndicator bool) image.Image {
		p, _ := valuePlugin(t)
		page := actionSettings{valueOptions: valueOptions{Min: 0, Max: 100}, SensorUID: localUID, ReadingID: 1, ReadingLabel: "Core 1", IsValid: true}
		showDial(t, p, "dl", dialActionSettings{Pages: []actionSettings{page, page, page}, ActiveIndex: 1, IndicatorFullscreen: fullscreenIndicator})
		tickDial(p, "dl")
		return pageImage(t, p, "dl", 1)
	}
	off, on := render(false), render(true)
	diff, outside := 0, 0
	gutterRight := dialStackedGutter(dialIndicatorDefaultSize)
	b := off.Bounds()
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			if color.RGBAModel.Convert(off.At(x, y)) != color.RGBAModel.Convert(on.At(x, y)) {
				diff++
				if x >= gutterRight {
					outside++
				}
			}
		}
	}
	if diff == 0 {
		t.Fatal("the fullscreen view is the same with the indicator on and off")
	}
	if outside > 0 {
		t.Fatalf("the indicator changed %d pixels outside the gutter on the left", outside)
	}
}

func sendDialSettings(t *testing.T, p *Plugin, ctx string, settings map[string]interface{}) {
	t.Helper()
	b, err := json.Marshal(map[string]interface{}{"dialSetSettings": settings})
	if err != nil {
		t.Fatal(err)
	}
	raw := json.RawMessage(b)
	p.OnSendToPlugin(&streamdeck.EvSendToPlugin{Action: dialAction, Context: ctx, Payload: &raw})
}

// A page that stays on the dial keeps its tile, with the history of its
// graph, wherever it moves to. A page that comes gets a tile and a page that
// goes loses it. What the inspector sends of a page the dial has is not
// taken: the page is the business of its tile.
func TestPagesKeepTheirTileWhenTheDialChanges(t *testing.T) {
	p, _ := valuePlugin(t)
	settings := showDial(t, p, "dl", dialActionSettings{Pages: []actionSettings{
		{valueOptions: valueOptions{Min: 0, Max: 100}, SensorUID: localUID, ReadingID: 1, IsValid: true},
		{valueOptions: valueOptions{Min: 0, Max: 100}, SensorUID: localUID, ReadingID: 2, IsValid: true},
	}})
	first, second := settings.Pages[0].PageID, settings.Pages[1].PageID
	g1, g2 := p.graphs[dialPageContext("dl", first)], p.graphs[dialPageContext("dl", second)]
	if g1 == nil || g2 == nil {
		t.Fatal("the pages have no tile")
	}

	// Swapped, with a stale copy of the first page and a third page added.
	sendDialSettings(t, p, "dl", map[string]interface{}{"pages": []map[string]interface{}{
		{"pageId": second},
		{"pageId": first, "sensorUid": "/stale", "readingId": "9"},
		{"sensorUid": localUID, "readingId": "3", "isValid": true},
	}})
	settings = p.dialSettings["dl"]
	if len(settings.Pages) != 3 || settings.Pages[0].PageID != second || settings.Pages[1].PageID != first {
		t.Fatalf("pages after the swap: %+v", settings.Pages)
	}
	if settings.Pages[1].SensorUID != localUID || settings.Pages[1].ReadingID != 1 {
		t.Fatalf("the dial took the stale copy of a page it has: %+v", settings.Pages[1])
	}
	if p.graphs[dialPageContext("dl", first)] != g1 || p.graphs[dialPageContext("dl", second)] != g2 {
		t.Fatal("a page that stayed got a new graph: its history is gone")
	}
	third := settings.Pages[2].PageID
	if third == "" || third == first || third == second || p.graphs[dialPageContext("dl", third)] == nil {
		t.Fatalf("the new page has id %q and no tile of its own", third)
	}
	if settings.Pages[2].Max <= settings.Pages[2].Min {
		t.Fatalf("the new page has no scale: %d..%d", settings.Pages[2].Min, settings.Pages[2].Max)
	}
	if settings.Pages[2].TitleFontSize != pageSurface.titleFont || settings.Pages[2].ValueFontSize != pageSurface.valueFont {
		t.Fatalf("the new page has font sizes %v and %v, want those of a dial", settings.Pages[2].TitleFontSize, settings.Pages[2].ValueFontSize)
	}

	// The first page goes.
	sendDialSettings(t, p, "dl", map[string]interface{}{"pages": []map[string]interface{}{{"pageId": second}, {"pageId": third}}})
	if p.graphs[dialPageContext("dl", first)] != nil {
		t.Fatal("a page that left the dial still has its tile")
	}
	if _, err := p.am.getSettings(dialPageContext("dl", first)); err == nil {
		t.Fatal("a page that left the dial is still polled")
	}
	if p.graphs[dialPageContext("dl", second)] != g2 {
		t.Fatal("the page that stayed lost its graph")
	}
}

// The snooze of a page stays when its threshold is no longer exceeded, and
// the page no longer names the threshold.
func TestPageKeepsSnoozeWhenThresholdDrops(t *testing.T) {
	p, _ := valuePlugin(t)
	settings := showDial(t, p, "dl", dialActionSettings{Pages: []actionSettings{{valueOptions: valueOptions{Min: 0, Max: 100,

		Thresholds: []Threshold{{ID: "t1", Enabled: true, Operator: ">=", Value: 90}}}, keyOptions: keyOptions{SnoozeDurations: []int{0}}, SensorUID: localUID, ReadingID: 1, IsValid: true,
	}}})
	pageCtx := dialPageContext("dl", settings.Pages[0].PageID)
	s, _ := p.am.getSettings(pageCtx)
	s.CurrentThresholdID = "t1"
	p.am.SetAction(readingAction, pageCtx, &s)
	p.setThresholdSnooze(pageCtx, 0, time.Now())

	tickDial(p, "dl")

	if _, ok := p.currentThresholdSnooze(pageCtx, time.Now()); !ok {
		t.Fatal("the snooze of the page is gone after the threshold dropped")
	}
	if id := p.dialSettings["dl"].Pages[0].CurrentThresholdID; id != "" {
		t.Fatalf("the page still names threshold %q", id)
	}
}

// A threshold with BringToFront makes its page the active one on the tick
// its alarm fires, and not again while it stays active.
func TestPageBringToFront(t *testing.T) {
	dial := func(bringToFront bool) *Plugin {
		p, _ := valuePlugin(t)
		showDial(t, p, "dl", dialActionSettings{Pages: []actionSettings{
			{valueOptions: valueOptions{Min: 0, Max: 100}, SensorUID: localUID, ReadingID: 1, IsValid: true},
			// Reading 2 is 60 %: ">= 50" fires at once.
			{valueOptions: valueOptions{Min: 0, Max: 100,
				Thresholds: []Threshold{{ID: "t1", Enabled: true, Operator: ">=", Value: 50, DwellMs: 0, BringToFront: bringToFront}}}, SensorUID: localUID, ReadingID: 2, IsValid: true,
			},
		}})
		return p
	}

	p := dial(true)
	tickDial(p, "dl")
	if got := p.dialSettings["dl"].ActiveIndex; got != 1 {
		t.Fatalf("active page %d after the alarm fired, want the page of the alarm", got)
	}
	// Back to the first page by hand: the alarm stays active and must not pull
	// the page to the front again.
	p.dialSettings["dl"].ActiveIndex = 0
	tickDial(p, "dl")
	if got := p.dialSettings["dl"].ActiveIndex; got != 0 {
		t.Fatalf("active page %d on a later tick: bring to front is not on the edge alone", got)
	}

	p = dial(false)
	tickDial(p, "dl")
	if got := p.dialSettings["dl"].ActiveIndex; got != 0 {
		t.Fatalf("active page %d for a threshold that does not ask for the front", got)
	}
}

func tapDial(p *Plugin, ctx string) {
	ev := &streamdeck.EvTouchTap{Action: dialAction, Context: ctx}
	ev.Payload.Controller = "Encoder"
	p.OnTouchTap(ev)
}

// A tap on a page with thresholds and snooze durations starts the snooze,
// before an alarm is active as well, and a second tap ends it.
func TestTapStartsAndEndsSnoozeOnPageWithThresholds(t *testing.T) {
	p, _ := valuePlugin(t)
	settings := showDial(t, p, "dl", dialActionSettings{Pages: []actionSettings{{valueOptions: valueOptions{Min: 0, Max: 100,

		Thresholds: []Threshold{{ID: "t1", Enabled: true, Operator: ">=", Value: 90}}}, keyOptions: keyOptions{SnoozeDurations: []int{0}}, SensorUID: localUID, ReadingID: 1, IsValid: true,
	}}})
	pageCtx := dialPageContext("dl", settings.Pages[0].PageID)

	tapDial(p, "dl")
	if _, ok := p.currentThresholdSnooze(pageCtx, time.Now()); !ok {
		t.Fatal("a tap did not start the snooze")
	}
	tapDial(p, "dl")
	if _, ok := p.currentThresholdSnooze(pageCtx, time.Now()); ok {
		t.Fatal("a second tap did not end the snooze")
	}
}

func TestTapDoesNothingOnPageWithoutThresholds(t *testing.T) {
	p, _ := valuePlugin(t)
	settings := showDial(t, p, "dl", dialActionSettings{Pages: []actionSettings{{valueOptions: valueOptions{Min: 0, Max: 100}, keyOptions: keyOptions{SnoozeDurations: []int{0}}, SensorUID: localUID, ReadingID: 1, IsValid: true}}})
	tapDial(p, "dl")
	if _, ok := p.currentThresholdSnooze(dialPageContext("dl", settings.Pages[0].PageID), time.Now()); ok {
		t.Fatal("a tap started a snooze on a page without thresholds")
	}
}

// Without snooze durations a tap clears a sticky threshold that is active.
func TestTapClearsStickyThreshold(t *testing.T) {
	p, _ := valuePlugin(t)
	settings := showDial(t, p, "dl", dialActionSettings{Pages: []actionSettings{{valueOptions: valueOptions{Min: 0, Max: 100,
		Thresholds: []Threshold{{ID: "t1", Enabled: true, Operator: ">=", Value: 90, Sticky: true}}}, SensorUID: localUID, ReadingID: 1, IsValid: true,
	}}})
	pageCtx := dialPageContext("dl", settings.Pages[0].PageID)
	p.thresholdStates[pageCtx] = map[string]*thresholdRuntimeState{"t1": {Active: true, Latched: true}}
	s, _ := p.am.getSettings(pageCtx)
	s.CurrentThresholdID = "t1"
	p.am.SetAction(readingAction, pageCtx, &s)

	tapDial(p, "dl")

	if got, _ := p.am.getSettings(pageCtx); got.CurrentThresholdID != "" {
		t.Fatalf("the tile still names threshold %q after the tap", got.CurrentThresholdID)
	}
	if id := p.dialSettings["dl"].Pages[0].CurrentThresholdID; id != "" {
		t.Fatalf("the page still stores threshold %q after the tap", id)
	}
}

// A Derived page shows what a Derived tile shows for the same slots: the
// code is the same, the surface is the dial.
func TestDerivedPageShowsWhatTheDerivedTileShows(t *testing.T) {
	for formula, want := range map[string]string{"average": "40%", "sum": "80%", "max": "60%", "min": "20%", "delta": "40%"} {
		t.Run(formula, func(t *testing.T) {
			p, _ := valuePlugin(t)
			tile := derivedActionSettings{valueOptions: valueOptions{Min: 0, Max: 100, Title: "Cores"}, Formula: formula, SlotCount: 2}
			tile.Slots[0], tile.Slots[1] = coreSlot(1), coreSlot(2)
			settings := showDial(t, p, "dl", dialActionSettings{Pages: []actionSettings{derivedPage(t, tile)}})
			tickDial(p, "dl")

			g := p.derivedStates[dialPageContext("dl", settings.Pages[0].PageID)].graph
			if got := g.LabelText(1); got != want {
				t.Fatalf("the page shows %q, want %q", got, want)
			}
			if got := g.LabelText(0); got != "Cores" {
				t.Fatalf("title %q, want the title of the tile", got)
			}
			im := pageImage(t, p, "dl", 0)
			if im.Bounds().Dx() != dialWidth || im.Bounds().Dy() != dialHeight {
				t.Fatalf("the page is %v, want the size of a dial segment", im.Bounds())
			}

			keyTile := tile
			p.derivedSettings["d"] = &keyTile
			p.derivedStates["d"] = &derivedState{graph: initDerivedGraph(&keyTile, keySurface)}
			p.lastPollTime["d"] = 0
			p.updateDerivedTile("d")
			if key := p.derivedStates["d"].graph.LabelText(1); key != want {
				t.Fatalf("the Derived tile on a key shows %q and the page %q", key, want)
			}
		})
	}
}

// A page stored from a Derived preset, as the dial stored it before a page
// was a tile, becomes a Derived tile with the display of the page.
func TestStoredDerivedPageBecomesADerivedTile(t *testing.T) {
	source := &derivedSource{Formula: "max", SlotCount: 2}
	source.Slots[0], source.Slots[1] = coreSlot(1), coreSlot(2)
	settings := dialActionSettings{Pages: []actionSettings{{valueOptions: valueOptions{Title: "Cores", Min: 0, Max: 100, HighlightColor: "#ff0000"}, IsValid: true, Derived: source}}}
	if !normalizeDialPages(&settings) {
		t.Fatal("the stored derived page was left as it is")
	}
	page := settings.Pages[0]
	if page.Action != pageKindDerived || page.Derived != nil || len(page.Tile) == 0 {
		t.Fatalf("the page is %+v", page)
	}
	tile, err := decodeDerivedSettings(pageTileSettings(&page))
	if err != nil {
		t.Fatal(err)
	}
	if tile.Formula != "max" || tile.SlotCount != 2 || tile.Slots[1].ReadingID != 2 || tile.Title != "Cores" || tile.HighlightColor != "#ff0000" {
		t.Fatalf("the tile is %+v", tile)
	}
	if got := strings.Join(dialPageSensorUIDs(&page), ","); got != localUID+","+localUID {
		t.Fatalf("sensors of the page: %q", got)
	}

	p, _ := valuePlugin(t)
	showDial(t, p, "dl", dialActionSettings{Pages: []actionSettings{{valueOptions: valueOptions{Title: "Cores", Min: 0, Max: 100}, IsValid: true, Derived: source}}})
	tickDial(p, "dl")
	if got := p.derivedStates[dialPageContext("dl", p.dialSettings["dl"].Pages[0].PageID)].graph.LabelText(1); got != "60%" {
		t.Fatalf("the converted page shows %q, want 60%%", got)
	}
}

// A page that reads no sensor of a Reading page stores nothing of a tile.
func TestReadingPageStoresNoTile(t *testing.T) {
	settings := dialActionSettings{Pages: []actionSettings{{SensorUID: localUID, ReadingID: 1, IsValid: true}}}
	normalizeDialPages(&settings)
	stored, _ := json.Marshal(&settings)
	for _, key := range []string{`"derived"`, `"tile"`, `"action"`} {
		if strings.Contains(string(stored), key) {
			t.Fatalf("a reading page stores %s: %s", key, stored)
		}
	}
}

// What a page shows without data: the dial says why.
func TestPageWithoutData(t *testing.T) {
	derived := func(slots ...derivedSlotSettings) actionSettings {
		tile := derivedActionSettings{valueOptions: valueOptions{Min: 0, Max: 100}, Formula: "average", SlotCount: len(slots)}
		copy(tile.Slots[:], slots)
		return derivedPage(t, tile)
	}
	remote := func(id int32) derivedSlotSettings {
		return derivedSlotSettings{SensorUID: remoteUID, ReadingID: id, IsValid: true}
	}
	for _, tc := range []struct {
		name    string
		page    actionSettings
		stopped bool
		want    string
	}{
		{"reading polling", actionSettings{valueOptions: valueOptions{Min: 0, Max: 100}, SensorUID: localUID, ReadingID: 1, IsValid: true}, false, ""},
		{"reading stopped", actionSettings{valueOptions: valueOptions{Min: 0, Max: 100}, SensorUID: localUID, ReadingID: 1, IsValid: true}, true, productInfo.Short + " unavailable"},
		{"reading on another machine that is not there", actionSettings{valueOptions: valueOptions{Min: 0, Max: 100}, SensorUID: remoteUID, ReadingID: 1, IsValid: true}, false, "Source unavailable"},
		{"reading id gone", actionSettings{valueOptions: valueOptions{Min: 0, Max: 100}, SensorUID: localUID, ReadingID: 999, ReadingLabel: "Core 1", IsValid: true}, false, "Reading missing"},
		{"reading page not set", actionSettings{}, false, "Page empty"},
		{"derived polling", derived(coreSlot(1), coreSlot(2)), false, ""},
		{"derived stopped", derived(coreSlot(1), coreSlot(2)), true, productInfo.Short + " unavailable"},
		{"derived on another machine that is not there", derived(remote(1), remote(2)), false, "Source unavailable"},
		{"derived without slots", derived(derivedSlotSettings{}, derivedSlotSettings{}), false, "Page empty"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, hw := valuePlugin(t)
			if tc.stopped {
				hw.pollTime = uint64(time.Now().Add(-time.Minute).UnixNano())
			}
			showDial(t, p, "dl", dialActionSettings{Pages: []actionSettings{tc.page}})
			tickDial(p, "dl")
			if got := dialNotice(p, "dl"); got != tc.want {
				t.Fatalf("the dial shows %q, want %q", got, tc.want)
			}
			if tc.name == "reading id gone" && p.dialSettings["dl"].Pages[0].ReadingID != 999 {
				t.Fatalf("the page moved to reading %d: a stale id stays as it is", p.dialSettings["dl"].Pages[0].ReadingID)
			}
		})
	}
}

// A Composite page and a Clock page draw on the size of a dial segment.
func TestCompositeAndClockPagesDrawOnTheDial(t *testing.T) {
	p, _ := valuePlugin(t)
	composite := compositeActionSettings{SlotCount: 2, Mode: "both"}
	for i := 0; i < 2; i++ {
		composite.Slots[i] = compositeSlotDefaults[i]
		composite.Slots[i].SensorUID, composite.Slots[i].ReadingID, composite.Slots[i].IsValid = localUID, int32(i+1), true
		composite.Slots[i].ReadingLabel = "Core"
		composite.Slots[i].Max = 100
	}
	cb, _ := json.Marshal(&composite)
	settings := showDial(t, p, "dl", dialActionSettings{Pages: []actionSettings{
		{Action: pageKindComposite, Tile: cb},
		{Action: pageKindClock, Tile: json.RawMessage(`{"staticColon":true}`)},
	}})
	tickDial(p, "dl")
	p.updateClocks(time.Now())

	for i, name := range []string{"composite", "clock"} {
		im := pageImage(t, p, "dl", i)
		if im.Bounds().Dx() != dialWidth || im.Bounds().Dy() != dialHeight {
			t.Fatalf("the %s page is %v, want %dx%d", name, im.Bounds(), dialWidth, dialHeight)
		}
		lit := 0
		for y := 0; y < dialHeight; y++ {
			for x := 20; x < dialWidth-20; x++ {
				if c := color.RGBAModel.Convert(im.At(x, y)).(color.RGBA); c.R > 60 || c.G > 60 || c.B > 60 {
					lit++
				}
			}
		}
		if lit < 50 {
			t.Fatalf("the %s page shows %d lit pixels: it drew nothing", name, lit)
		}
	}
	if got := dialPageLabel(&settings.Pages[1]); got != "Clock" {
		t.Fatalf("the clock page is named %q in the list", got)
	}
	if got := strings.Join(dialSensorUIDs(settings), ","); got != localUID+","+localUID {
		t.Fatalf("sensors of the dial: %q", got)
	}

	// The clock on a key is the clock it was.
	key, err := renderClock(time.Now(), clockSettings{StaticColon: true}, keySurface)
	if err != nil {
		t.Fatal(err)
	}
	if im, _ := png.Decode(bytes.NewReader(key)); im.Bounds().Dx() != tileWidth || im.Bounds().Dy() != tileHeight {
		t.Fatalf("the clock on a key is %v", im.Bounds())
	}
}

func pageMessage(t *testing.T, p *Plugin, ctx, pageID, event string, payload interface{}) {
	t.Helper()
	b, err := json.Marshal(map[string]interface{}{"dialPage": map[string]interface{}{"pageId": pageID, "event": event, "payload": payload}})
	if err != nil {
		t.Fatal(err)
	}
	raw := json.RawMessage(b)
	p.OnSendToPlugin(&streamdeck.EvSendToPlugin{Action: dialAction, Context: ctx, Payload: &raw})
}

// The inspector of a page talks to the tile of that page through the dial:
// what it sends reaches the handlers of the tile, what the tile stores lands
// in the page, and what the tile answers comes back marked with the page.
func TestInspectorOfAPageReachesItsTile(t *testing.T) {
	f := newTileFixture(t)
	useRepoFont(t)
	hw := &valueHW{pollTime: uint64(time.Now().UnixNano())}
	f.p.backend = &testBackend{hw: hw}
	p := readyForPages(t, f.p)
	settings := showDial(t, p, "dl", dialActionSettings{Pages: []actionSettings{
		{valueOptions: valueOptions{Min: 0, Max: 100}, SensorUID: localUID, ReadingID: 1, IsValid: true},
		{Action: pageKindClock, Tile: json.RawMessage(`{}`)},
	}})
	reading, clock := settings.Pages[0].PageID, settings.Pages[1].PageID
	f.rec.take()

	// The title field of the page, which a key has in Stream Deck itself.
	pageMessage(t, p, "dl", reading, "titleParametersDidChange", map[string]interface{}{"title": "Mine", "titleParameters": map[string]interface{}{"showTitle": false}})
	if got := p.dialSettings["dl"].Pages[0].Title; got != "Mine" {
		t.Fatalf("the title of the page is %q after the inspector of its tile set it", got)
	}
	if got, _ := p.am.getSettings(dialPageContext("dl", reading)); got.Title != "Mine" {
		t.Fatalf("the tile holds title %q", got.Title)
	}
	if id := p.dialSettings["dl"].Pages[0].PageID; id != reading {
		t.Fatalf("the page lost its id: %q", id)
	}
	stored, relabeled := false, false
	for _, ev := range f.rec.take() {
		if ev.Event == "setSettings" && ev.Context == "dl" {
			stored = true
		}
		if ev.Event == "setSettings" && ev.Context != "dl" {
			t.Fatalf("settings were sent to Stream Deck for context %q, which it does not know", ev.Context)
		}
		if ev.Event == "sendToPropertyInspector" && strings.Contains(string(ev.Payload.DialSettings), `"label":"Mine"`) {
			relabeled = true
		}
	}
	if !stored {
		t.Fatal("the settings of the dial were not stored after a page changed")
	}
	if !relabeled {
		t.Fatal("the inspector of the dial was not told the page has another name")
	}

	// The inspector of the page connects: the tile answers, marked with the page.
	pageMessage(t, p, "dl", reading, "sendToPlugin", map[string]interface{}{"property_inspector": "propertyInspectorConnected"})
	answered := false
	for _, ev := range f.rec.take() {
		if ev.Context != "dl" {
			t.Fatalf("%s went to context %q", ev.Event, ev.Context)
		}
		if ev.Event == "sendToPropertyInspector" && strings.Contains(string(ev.Payload.DialPage), `"pageId":"`+reading+`"`) {
			answered = true
		}
	}
	if !answered {
		t.Fatal("the tile did not answer the inspector of its page")
	}

	// The Clock inspector stores the settings of its tile itself.
	pageMessage(t, p, "dl", clock, "setSettings", map[string]interface{}{"twelveHour": true, "staticColon": true})
	if got := string(p.dialSettings["dl"].Pages[1].Tile); !strings.Contains(got, `"twelveHour":true`) {
		t.Fatalf("the clock page stores %s", got)
	}
	if state := p.clockContexts[dialPageContext("dl", clock)]; state == nil || !state.settings.TwelveHour {
		t.Fatal("the clock of the page did not take its new settings")
	}
	pageMessage(t, p, "dl", clock, "getSettings", nil)
	got := false
	for _, ev := range f.rec.take() {
		if ev.Event == "sendToPropertyInspector" && strings.Contains(string(ev.Payload.DialPage), `"didReceiveSettings"`) && strings.Contains(string(ev.Payload.DialPage), `"twelveHour":true`) {
			got = true
		}
	}
	if !got {
		t.Fatal("the inspector of the clock page did not get the settings of its tile")
	}
}

// Tile source on a dial moves every page as its own kind of tile moves.
func TestTileSourceMovesEveryPage(t *testing.T) {
	p, _ := valuePlugin(t)
	tile := derivedActionSettings{valueOptions: valueOptions{Min: 0, Max: 100}, Formula: "sum", SlotCount: 2}
	tile.Slots[0], tile.Slots[1] = coreSlot(1), coreSlot(2)
	showDial(t, p, "dl", dialActionSettings{Pages: []actionSettings{
		{valueOptions: valueOptions{Min: 0, Max: 100}, SensorUID: localUID, ReadingID: 1, IsValid: true},
		derivedPage(t, tile),
		{Action: pageKindClock, Tile: json.RawMessage(`{}`)},
	}})
	p.setTileSource(dialAction, "dl", "remote0")
	if got := strings.Join(dialSensorUIDs(p.dialSettings["dl"]), ","); got != remoteUID+","+remoteUID+","+remoteUID {
		t.Fatalf("sensors after the move: %q", got)
	}
	p.setTileSource(dialAction, "dl", hwsensorsservice.LocalSourceID)
	if got := strings.Join(dialSensorUIDs(p.dialSettings["dl"]), ","); got != localUID+","+localUID+","+localUID {
		t.Fatalf("sensors after the move back: %q", got)
	}
	if len(p.dialSettings["dl"].Pages) != 3 || p.dialSettings["dl"].Pages[2].Action != pageKindClock {
		t.Fatalf("the pages after the move: %+v", p.dialSettings["dl"].Pages)
	}
}

// A dial that goes takes the tiles of its pages with it.
func TestDialThatGoesTakesItsPages(t *testing.T) {
	p, _ := valuePlugin(t)
	settings := showDial(t, p, "dl", dialActionSettings{Pages: []actionSettings{
		{valueOptions: valueOptions{Min: 0, Max: 100}, SensorUID: localUID, ReadingID: 1, IsValid: true},
		{Action: pageKindClock, Tile: json.RawMessage(`{}`)},
	}})
	reading, clock := dialPageContext("dl", settings.Pages[0].PageID), dialPageContext("dl", settings.Pages[1].PageID)
	if p.graphs[reading] == nil || p.clockContexts[clock] == nil {
		t.Fatal("the pages have no tile")
	}
	ev := &streamdeck.EvWillDisappear{}
	ev.Action, ev.Context, ev.Payload.Controller = dialAction, "dl", "Encoder"
	p.OnWillDisappear(ev)
	if p.graphs[reading] != nil || p.clockContexts[clock] != nil || p.dialSettings["dl"] != nil {
		t.Fatal("the dial is gone and its pages are still there")
	}
}

// The dial inspector gets the presets of the Derived inspector next to its
// settings, and an empty list when none is saved.
func TestDialInspectorGetsTheDerivedPresets(t *testing.T) {
	presetsSent := func(f *tileFixture) string {
		t.Helper()
		f.p.handleDialPropertyInspectorConnected(&streamdeck.EvSendToPlugin{Action: dialAction, Context: "dl"})
		for _, ev := range f.rec.take() {
			if ev.Event == "sendToPropertyInspector" && ev.Payload.DerivedPresets != nil {
				return string(ev.Payload.DerivedPresets)
			}
		}
		t.Fatal("the inspector got no derivedPresets")
		return ""
	}

	f := newTileFixture(t)
	readyForPages(t, f.p)
	f.poll(true, true)
	if got := presetsSent(f); got != "[]" {
		t.Fatalf("without presets the inspector got %s, want []", got)
	}

	f.p.globalSettings.DerivedPresets = json.RawMessage(`[{"name":"Core average","formula":"average","slotCount":2}]`)
	if got := presetsSent(f); !strings.Contains(got, `"Core average"`) {
		t.Fatalf("the inspector got %s, want the saved preset", got)
	}
}

// The stacked overview has a strip for every kind of page: a reading with
// its graph, the clock with the day and the time as text, and a tile without
// a title and a value of its own shown whole.
func TestStackedOverviewShowsEveryKindOfPage(t *testing.T) {
	p, _ := valuePlugin(t)
	composite := compositeActionSettings{SlotCount: 2, Mode: "both"}
	for i := 0; i < 2; i++ {
		composite.Slots[i] = compositeSlotDefaults[i]
		composite.Slots[i].SensorUID, composite.Slots[i].ReadingID, composite.Slots[i].IsValid = localUID, int32(i+1), true
		composite.Slots[i].ReadingLabel, composite.Slots[i].Max = "Core", 100
	}
	cb, _ := json.Marshal(&composite)
	settings := showDial(t, p, "dl", dialActionSettings{
		ActiveIndex: 1, OverviewStyle: "stacked",
		Pages: []actionSettings{
			{valueOptions: valueOptions{Min: 0, Max: 100}, SensorUID: localUID, ReadingID: 1, IsValid: true},
			{Action: pageKindClock, Tile: json.RawMessage(`{"staticColon":true}`)},
			{Action: pageKindComposite, Tile: cb},
		},
	})
	tickDial(p, "dl")
	p.updateClocks(time.Now())

	now := time.Now()
	title, value, ok := p.dialPageSummary("dl", &settings.Pages[1], now)
	wantTime, _ := clockTimeText(now, clockSettings{})
	if !ok || value != wantTime || !strings.Contains(title, strings.ToUpper(now.Format("Mon"))) {
		t.Fatalf("the clock page in two texts: %q and %q (ok=%v), want the day and %q", title, value, ok, wantTime)
	}
	if title, value, ok := p.dialPageSummary("dl", &settings.Pages[2], now); !ok || title != "Core · Core" || value != "20%  60%" {
		t.Fatalf("the composite page in two texts: %q and %q (ok=%v), want the names and the values of its slots", title, value, ok)
	}
	if _, _, ok := p.dialPageSummary("dl", &settings.Pages[0], now); ok {
		t.Fatal("a reading page has its graph for a strip, not two texts")
	}

	b, err := p.renderDialStacked("dl", settings)
	if err != nil || len(b) == 0 {
		t.Fatalf("renderDialStacked: %v, %d bytes", err, len(b))
	}
	im, err := png.Decode(bytes.NewReader(b))
	if err != nil {
		t.Fatal(err)
	}
	_, _, rects := dialStackedLayout(settings.ActiveIndex, len(settings.Pages), dialStackedGutter(dialIndicatorSize(settings)), dialOverviewCap(settings))
	if len(rects) != 3 {
		t.Fatalf("%d strips, want 3", len(rects))
	}
	for i, name := range []string{"reading", "clock", "composite"} {
		bright := 0
		r := rects[i].Inset(3)
		for y := r.Min.Y; y < r.Max.Y; y++ {
			for x := r.Min.X; x < r.Max.X; x++ {
				if c := color.RGBAModel.Convert(im.At(x, y)).(color.RGBA); c.R > 120 || c.G > 120 || c.B > 120 {
					bright++
				}
			}
		}
		if bright < 20 {
			t.Fatalf("the strip of the %s page shows %d bright pixels: it is empty", name, bright)
		}
	}
}

// A Composite page in the stacked overview shows the graphs of its slots, as
// a Reading page shows its own, and not text alone.
func TestStackedOverviewDrawsTheGraphsOfAComposite(t *testing.T) {
	strip := func(mode string) image.Image {
		p, hw := valuePlugin(t)
		composite := compositeActionSettings{SlotCount: 2, Mode: mode}
		for i := 0; i < 2; i++ {
			composite.Slots[i] = compositeSlotDefaults[i]
			composite.Slots[i].SensorUID, composite.Slots[i].ReadingID, composite.Slots[i].IsValid = localUID, int32(i+1), true
			composite.Slots[i].ReadingLabel, composite.Slots[i].Max = "Core", 100
		}
		cb, _ := json.Marshal(&composite)
		settings := showDial(t, p, "dl", dialActionSettings{OverviewStyle: "stacked", Pages: []actionSettings{{Action: pageKindComposite, Tile: cb}}})
		for i := 0; i < 150; i++ {
			hw.pollTime = uint64(time.Now().UnixNano())
			tickDial(p, "dl")
		}
		b, err := p.renderDialStacked("dl", settings)
		if err != nil || len(b) == 0 {
			t.Fatalf("the stacked overview drew nothing: %v", err)
		}
		im, err := png.Decode(bytes.NewReader(b))
		if err != nil {
			t.Fatal(err)
		}
		return im
	}
	if n := differingPixels(strip("text"), strip("both")); n < 200 {
		t.Fatalf("a Composite page with graphs differs in %d pixels from one with text alone: its graphs are not drawn", n)
	}
}

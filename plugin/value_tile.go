package plugin

import (
	"fmt"
	"image/color"
	"strconv"
	"time"

	"github.com/moeilijk/streamdeck-core/graph"
	hwsensorsservice "github.com/moeilijk/streamdeck-core/service"
	"github.com/moeilijk/streamdeck-core/streamdeck"
)

// A tile that shows a value is drawn and changed by the code in this file,
// whatever kind of tile it is: a Reading tile, a Derived tile or one slot of
// a Composite tile. They all carry valueOptions and keyOptions, so an option
// that is handled here exists for every one of them.

func colorOr(hex string, def color.RGBA) *color.RGBA {
	if hex == "" {
		return &def
	}
	return hexToRGBA(hex)
}

// newValueGraph makes the graph of a tile that shows one value, with the
// labels of its title, its value, its alert text and its unit.
func newValueGraph(s *actionSettings, sf surface) *graph.Graph {
	tfSize, vfSize := sf.titleFont, sf.valueFont
	if s.TitleFontSize != 0 {
		tfSize = s.TitleFontSize
	}
	if s.ValueFontSize != 0 {
		vfSize = s.ValueFontSize
	}
	fgColor := colorOr(s.ForegroundColor, color.RGBA{0, 81, 40, 255})
	bgColor := colorOr(s.BackgroundColor, color.RGBA{0, 0, 0, 255})
	hlColor := colorOr(s.HighlightColor, color.RGBA{0, 158, 0, 255})
	tColor := colorOr(s.TitleColor, color.RGBA{183, 183, 183, 255})
	vtColor := colorOr(s.ValueTextColor, color.RGBA{255, 255, 255, 255})

	g := graph.NewGraph(sf.width, sf.height, s.Min, s.Max, fgColor, bgColor, hlColor)
	g.SetLabel(0, "", sf.titleY, tColor)
	g.SetLabelFontSize(0, tfSize)
	g.SetLabel(1, "", sf.valueY, vtColor)
	g.SetLabelFontSize(1, vfSize)
	g.SetLabel(2, "", sf.alertY, vtColor)
	g.SetLabelFontSize(2, sf.alertFontFor(vfSize))
	g.SetLabel(labelUnit, "", sf.valueY, vtColor)
	if s.GraphHeightPct > 0 {
		g.SetHeightPct(s.GraphHeightPct)
	}
	if s.GraphLineThickness > 0 {
		g.SetLineThickness(s.GraphLineThickness)
	}
	g.SetStyle(s.GraphStyle)
	g.SetCondensedFont(s.CondensedFont)
	g.SetTextShadow(s.TextShadow)
	g.SetTextStroke(s.TextStroke)
	if s.TextStrokeColor != "" {
		g.SetTextStrokeColor(hexToRGBA(s.TextStrokeColor))
	}
	applyTextLayout(g, s)
	applyUnitTextColor(g, s)
	return g
}

// valueSample is what a tile has to show at one moment.
type valueSample struct {
	title        string  // the text of the title label, "" for none
	value        float64 // what the thresholds look at
	graphValue   float64 // what the graph draws
	displayValue float64 // what the value label shows
	unit         string
	readingType  hwsensorsservice.ReadingType
	low, high    float64 // the range the source reports, for the sensor scale
	// smooth applies the smoothing of the tile to the graph and the display
	// value. nil when the tile does none.
	smooth func(graphValue, displayValue float64) (float64, float64)
}

// drawValue draws a tile that shows one value and returns its image. o holds
// the options of the tile; o.CurrentThresholdID is moved to the threshold
// that is active now, and changed reports that it moved, so the caller
// stores it. idle is the value the idle fade looks at.
func (p *Plugin) drawValue(ctx string, g *graph.Graph, o *actionSettings, s valueSample, force bool) (b []byte, idle float64, changed bool, err error) {
	graphValue, displayValue := s.graphValue, s.displayValue
	graphMode := o.GraphMode

	switch o.ScaleMode {
	case "auto":
		min, max := g.AutoRange(graphValue)
		g.SetRange(min, max)
	case "sensor":
		min, max := sensorScale(s.low, s.high, graphValue, o.Min, o.Max)
		g.SetRange(min, max)
	default:
		g.SetRange(o.Min, o.Max)
	}

	if s.smooth != nil {
		graphValue, displayValue = s.smooth(graphValue, displayValue)
	}

	valueTextNoUnit, displayText := p.formatDisplayValue(displayValue, s.unit, o.Format, s.readingType)

	now := time.Now()

	// Thresholds look at the raw value, by priority, highest first.
	p.mu.RLock()
	thresholds := p.resolveThresholdsForEval(o.Thresholds, o.SuppressedGlobalIDs, s.readingType)
	p.mu.RUnlock()
	activeThreshold := p.evaluateThresholds(ctx, s.value, thresholds, now)

	newThresholdID := ""
	alertText := ""
	if activeThreshold != nil {
		newThresholdID = activeThreshold.ID
		if activeThreshold.Text != "" {
			alertText = p.applyThresholdText(activeThreshold.Text, valueTextNoUnit, s.unit)
		}
	}

	snoozeState, snoozed, snoozeChanged := p.currentThresholdSnoozeState(ctx, now)
	// A key drops its snooze with the alert. A page of a dial keeps it: there
	// a tap snoozes before an alert is active as well.
	if activeThreshold == nil && !surfaceOf(ctx).dialPage {
		if p.clearThresholdSnooze(ctx) {
			snoozeChanged = true
		}
		snoozed = false
		snoozeState = thresholdSnoozeState{}
	}
	if snoozeChanged {
		force = true
	}

	// Colours go on before drawing, so this frame matches the threshold state.
	if force || newThresholdID != o.CurrentThresholdID {
		if activeThreshold != nil && !snoozed {
			p.applyThresholdColors(g, activeThreshold)
			applyUnitTextColor(g, o)
			p.noteThresholdActive(ctx, activeThreshold)
		} else {
			p.applyNormalColors(g, o)
		}
		changed = newThresholdID != o.CurrentThresholdID
		o.CurrentThresholdID = newThresholdID
	}

	// The value label shows the value with or without the unit, depending on
	// where the unit is displayed. The unit label carries it in the below mode.
	valueLabelText, unitLabelText := unitLabelTexts(o.UnitDisplay, valueTextNoUnit, displayText, s.unit)

	renderDisplayText, renderAlertText, renderGraphValue, freezeGraph := p.resolveThresholdDisplay(
		ctx, activeThreshold, s.value, graphValue, valueLabelText, alertText,
	)
	if snoozed {
		renderDisplayText = valueLabelText
		renderAlertText = thresholdSnoozeText(snoozeState, now)
		renderGraphValue = graphValue
		freezeGraph = false
	}
	if graphMode == "text" {
		g.Clear()
	} else if !freezeGraph {
		g.Update(renderGraphValue)
	}

	if graphMode == "graph" {
		g.SetLabelText(0, "")
		g.SetLabelText(1, "")
		g.SetLabelText(2, "")
		g.SetLabelText(labelUnit, "")
	} else {
		g.SetLabelText(0, s.title)
		g.SetLabelText(1, renderDisplayText)
		if renderAlertText != "" {
			g.SetLabelText(2, renderAlertText)
			// The alert text sits where the unit would be. The alert wins.
			g.SetLabelText(labelUnit, "")
		} else {
			g.SetLabelText(2, "")
			g.SetLabelText(labelUnit, unitLabelText)
		}
	}

	b, err = g.EncodePNG()
	if err != nil {
		return nil, 0, changed, err
	}
	idle = graphValue
	if showsZero(valueTextNoUnit) {
		idle = 0
	}
	return b, idle, changed, nil
}

// --- the tile an inspector or a key press addresses ---

// tileTarget names what a message is about: a tile, and for a Composite tile
// the slot when the message is about one.
type tileTarget struct {
	action, ctx string
	slot        int // -1 when the message is about the tile as a whole
}

func targetOf(event *streamdeck.EvSendToPlugin, sdpi *evSdpiCollection) tileTarget {
	t := tileTarget{action: event.Action, ctx: event.Context, slot: -1}
	if sdpi != nil && sdpi.hasSlot {
		t.slot = sdpi.slot
	}
	return t
}

// view is a Derived tile as the settings of a Reading tile: the same options,
// without a reading of its own.
func (ds *derivedActionSettings) view() actionSettings {
	s := actionSettings{valueOptions: ds.valueOptions, keyOptions: ds.keyOptions, ShowTitleInGraph: ds.ShowTitleInGraph, GraphMode: ds.GraphMode, IsValid: true}
	s.Thresholds = append([]Threshold(nil), ds.Thresholds...)
	s.SensorUID, s.ReadingLabel = "derived", ds.Formula
	return s
}

// slotView is one slot of a Composite tile as the settings of a Reading
// tile: the options of the slot and those of the tile as a whole.
func (cs *compositeActionSettings) slotView(i int) actionSettings {
	slot := &cs.Slots[i]
	s := actionSettings{valueOptions: slot.valueOptions, keyOptions: cs.keyOptions, IsValid: slot.IsValid}
	s.Thresholds = append([]Threshold(nil), slot.Thresholds...)
	s.SensorUID, s.ReadingID, s.ReadingLabel = slot.SensorUID, slot.ReadingID, slot.ReadingLabel
	return s
}

// view is a Composite tile as a whole as the settings of a Reading tile: the
// options of the key, and the alert of the first slot that has one.
func (cs *compositeActionSettings) view() actionSettings {
	s := actionSettings{keyOptions: cs.keyOptions, IsValid: true}
	s.SensorUID = "composite"
	for i := 0; i < cs.SlotCount && i < len(cs.Slots); i++ {
		slot := &cs.Slots[i]
		s.Thresholds = append(s.Thresholds, slot.Thresholds...)
		if s.CurrentThresholdID == "" {
			s.CurrentThresholdID = slot.CurrentThresholdID
		}
		if s.ReadingLabel == "" {
			s.ReadingLabel = slot.Title
			if s.ReadingLabel == "" {
				s.ReadingLabel = slot.ReadingLabel
			}
		}
	}
	return s
}

// tileSettings gives the options of a tile as the settings of a Reading
// tile, whatever kind of tile it is, so the handlers of the Reading tile
// work on every kind. What it returns is a copy: storeTile puts it back.
func (p *Plugin) tileSettings(t tileTarget) (actionSettings, error) {
	switch t.action {
	case derivedAction:
		p.mu.RLock()
		defer p.mu.RUnlock()
		ds, ok := p.derivedSettings[t.ctx]
		if !ok {
			return actionSettings{}, fmt.Errorf("no derived tile on %s", t.ctx)
		}
		return ds.view(), nil
	case compositeAction:
		p.mu.RLock()
		defer p.mu.RUnlock()
		cs, ok := p.compositeSettings[t.ctx]
		if !ok {
			return actionSettings{}, fmt.Errorf("no composite tile on %s", t.ctx)
		}
		if t.slot >= 0 && t.slot < len(cs.Slots) {
			return cs.slotView(t.slot), nil
		}
		return cs.view(), nil
	default:
		return p.am.getSettings(t.ctx)
	}
}

// tileGraph is the graph the handlers of a tile change. A Composite tile
// builds its graphs from its settings again when they are stored, so it
// gets a graph to scribble on.
func (p *Plugin) tileGraph(t tileTarget) (*graph.Graph, bool) {
	p.mu.RLock()
	defer p.mu.RUnlock()
	switch t.action {
	case derivedAction:
		st, ok := p.derivedStates[t.ctx]
		if !ok || st.graph == nil {
			return nil, false
		}
		return st.graph, true
	case compositeAction:
		if _, ok := p.compositeStates[t.ctx]; !ok {
			return nil, false
		}
		return newValueGraph(&actionSettings{}, keySurface), true
	default:
		g, ok := p.graphs[t.ctx]
		return g, ok
	}
}

// storeTile puts the options of a tile back where they belong and stores
// the settings of the tile with Stream Deck.
func (p *Plugin) storeTile(t tileTarget, s *actionSettings) error {
	switch t.action {
	case derivedAction:
		p.mu.Lock()
		ds, ok := p.derivedSettings[t.ctx]
		if !ok {
			p.mu.Unlock()
			return fmt.Errorf("no derived tile on %s", t.ctx)
		}
		ds.valueOptions, ds.keyOptions = s.valueOptions, s.keyOptions
		ds.ShowTitleInGraph, ds.GraphMode = s.ShowTitleInGraph, s.GraphMode
		stored := *ds
		if st, ok := p.derivedStates[t.ctx]; ok {
			st.lastPollTime = 0
			st.smoothedInit = false
		}
		p.mu.Unlock()
		return p.sd.SetSettings(t.ctx, &stored)
	case compositeAction:
		p.mu.Lock()
		cs, ok := p.compositeSettings[t.ctx]
		if !ok {
			p.mu.Unlock()
			return fmt.Errorf("no composite tile on %s", t.ctx)
		}
		if cs.SmoothingAlpha != s.SmoothingAlpha {
			if st, ok := p.compositeStates[t.ctx]; ok {
				st.smoothedInit = [4]bool{}
			}
		}
		cs.keyOptions = s.keyOptions
		recolour := false
		if t.slot >= 0 && t.slot < len(cs.Slots) {
			slot := &cs.Slots[t.slot]
			recolour = slot.ForegroundColor != s.ForegroundColor || slot.BackgroundColor != s.BackgroundColor || slot.HighlightColor != s.HighlightColor
			slot.valueOptions = s.valueOptions
		}
		stored := *cs
		if st, ok := p.compositeStates[t.ctx]; ok {
			st.lastPollTime = 0
			if t.slot >= 0 && t.slot < len(st.graphs) {
				// New colours need a new graph. Everything else goes onto
				// the graph the slot has, which keeps what it drew.
				if recolour || st.graphs[t.slot] == nil {
					st.graphs[t.slot] = newCompositeGraph(&cs.Slots[t.slot], st.sf.orKey())
				} else {
					applyCompositeSlotGraph(st.graphs[t.slot], &cs.Slots[t.slot])
				}
			}
		}
		p.mu.Unlock()
		return p.sd.SetSettings(t.ctx, &stored)
	default:
		if err := p.sd.SetSettings(t.ctx, s); err != nil {
			return err
		}
		p.am.SetAction(t.action, t.ctx, s)
		return nil
	}
}

// redrawTile draws a tile again now.
func (p *Plugin) redrawTile(action, ctx string) {
	switch action {
	case derivedAction:
		p.mu.Lock()
		if st, ok := p.derivedStates[ctx]; ok {
			st.lastPollTime = 0
		}
		p.mu.Unlock()
		p.markThresholdDirty(ctx)
		p.updateDerivedTile(ctx)
	case compositeAction:
		p.markThresholdDirty(ctx)
		p.updateCompositeTile(ctx)
	default:
		p.refreshAction(action, ctx)
	}
}

// slotThresholdContext is the context the thresholds of one slot of a
// Composite tile keep their state under.
func slotThresholdContext(ctx string, slot int) string {
	return ctx + "|" + strconv.Itoa(slot)
}

// sharedFieldKey is the key the Reading tile uses for a field that a Derived
// or Composite inspector names differently.
func sharedFieldKey(key string) string {
	switch key {
	case "foregroundColor":
		return "foreground"
	case "backgroundColor":
		return "background"
	case "highlightColor":
		return "highlight"
	case "valueTextColor":
		return "valuetext"
	}
	return key
}

// thresholdContextOf is the context the thresholds of a target keep their
// state under: the tile, or the slot of a Composite tile.
func thresholdContextOf(t tileTarget) string {
	if t.action == compositeAction && t.slot >= 0 {
		return slotThresholdContext(t.ctx, t.slot)
	}
	return t.ctx
}

// sendTileThresholds tells the inspector of a tile its thresholds, after one
// was added, taken away or moved. A Composite inspector gets them with the
// slot they are of.
func (p *Plugin) sendTileThresholds(t tileTarget, settings *actionSettings) error {
	if t.action == compositeAction && t.slot >= 0 {
		return p.sd.SendToPropertyInspector(t.action, t.ctx, map[string]interface{}{
			"slotThresholds": map[string]interface{}{"slotIndex": t.slot, "thresholds": settings.Thresholds},
		})
	}
	return p.sendThresholdsToPI(t.action, t.ctx, settings)
}

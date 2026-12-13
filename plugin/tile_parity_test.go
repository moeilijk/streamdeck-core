package plugin

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/moeilijk/streamdeck-core/streamdeck"
)

// These tests come from one demand: every tile that shows a sensor value has
// every option a Reading tile has, on a key and on a page of a dial. A tile
// type is described here by how its settings are stored, nothing else, so a
// tile type that lacks an option fails without anyone thinking of it.

// parityKind is a tile type as these tests see it: its action and how the
// options of a value and of the key go into its stored settings.
type parityKind struct {
	name     string
	action   func() string
	pageKind string
	// settings builds the stored settings from the options of the value the
	// tile shows and the options of the key as a whole.
	settings func(value, key map[string]interface{}) map[string]interface{}
	// field is the key the inspector sends for an option of the value.
	field func(name string) string
	// stored finds an option in the settings the plugin stores for the tile.
	stored func(settings map[string]interface{}, name string, ofKey bool) interface{}
}

func parityMerge(dst map[string]interface{}, srcs ...map[string]interface{}) map[string]interface{} {
	for _, src := range srcs {
		for k, v := range src {
			dst[k] = v
		}
	}
	return dst
}

func paritySlot(reading string, extra ...map[string]interface{}) map[string]interface{} {
	return parityMerge(map[string]interface{}{"sensorUid": localUID, "readingId": reading, "isValid": true}, extra...)
}

func parityKinds() []parityKind {
	return []parityKind{
		{
			name: "reading", action: func() string { return readingAction }, pageKind: pageKindReading,
			settings: func(value, key map[string]interface{}) map[string]interface{} {
				return parityMerge(paritySlot("1"), map[string]interface{}{"title": "Core", "min": 0, "max": 100}, value, key)
			},
			field:  func(name string) string { return name },
			stored: func(s map[string]interface{}, name string, _ bool) interface{} { return s[name] },
		},
		{
			name: "derived", action: func() string { return derivedAction }, pageKind: pageKindDerived,
			settings: func(value, key map[string]interface{}) map[string]interface{} {
				return parityMerge(map[string]interface{}{
					"slotCount": 2, "formula": "sum", "title": "Sum", "min": 0, "max": 100,
					"slots": []interface{}{paritySlot("1"), paritySlot("2")},
				}, value, key)
			},
			field:  func(name string) string { return name },
			stored: func(s map[string]interface{}, name string, _ bool) interface{} { return s[name] },
		},
		{
			name: "composite", action: func() string { return compositeAction }, pageKind: pageKindComposite,
			settings: func(value, key map[string]interface{}) map[string]interface{} {
				// The Display of a Composite is its mode.
				if mode, ok := value["graphMode"]; ok {
					value = parityMerge(map[string]interface{}{}, value)
					delete(value, "graphMode")
					key = parityMerge(map[string]interface{}{"mode": mode}, key)
				}
				return parityMerge(map[string]interface{}{
					"slotCount": 2, "mode": "both",
					"slots": []interface{}{
						paritySlot("1", map[string]interface{}{"title": "Core", "min": 0, "max": 100}, value),
						paritySlot("2", map[string]interface{}{"min": 0, "max": 100}),
					},
				}, key)
			},
			field: func(name string) string { return "slot0_" + name },
			stored: func(s map[string]interface{}, name string, ofKey bool) interface{} {
				if ofKey {
					return s[name]
				}
				slots, _ := s["slots"].([]interface{})
				if len(slots) == 0 {
					return nil
				}
				slot, _ := slots[0].(map[string]interface{})
				return slot[name]
			},
		},
	}
}

// parityFixture is a plugin with live values and a recorder for what goes to
// Stream Deck.
type parityFixture struct {
	t   *testing.T
	p   *Plugin
	hw  *valueHW
	rec *sdRecorder
}

func newParityFixture(t *testing.T) *parityFixture {
	t.Helper()
	useRepoFont(t)
	f := newTileFixture(t)
	hw := &valueHW{pollTime: uint64(time.Now().UnixNano())}
	f.p.backend = &testBackend{hw: hw}
	readyForPages(t, f.p)
	return &parityFixture{t: t, p: f.p, hw: hw, rec: f.rec}
}

func parityRaw(t *testing.T, v interface{}) *json.RawMessage {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	raw := json.RawMessage(b)
	return &raw
}

// showKey puts a tile of this kind on a key.
func (f *parityFixture) showKey(kind parityKind, ctx string, settings map[string]interface{}) {
	f.t.Helper()
	f.p.OnWillAppear(&streamdeck.EvWillAppear{
		Action: kind.action(), Event: "willAppear", Context: ctx,
		Payload: streamdeck.EvWillAppearPayload{Settings: parityRaw(f.t, settings), Controller: "Keypad"},
	})
}

// showPage puts a tile of this kind on the only page of a dial and returns
// the context of the tile.
func (f *parityFixture) showPage(kind parityKind, dialCtx string, settings map[string]interface{}) string {
	f.t.Helper()
	page := map[string]interface{}{"action": kind.pageKind, "tile": settings}
	if kind.pageKind == pageKindReading {
		page = settings
	}
	raw := parityRaw(f.t, map[string]interface{}{"pages": []interface{}{page}})
	f.p.handleDialWillAppear(&streamdeck.EvWillAppear{
		Action: dialAction, Context: dialCtx,
		Payload: streamdeck.EvWillAppearPayload{Settings: raw, Controller: "Encoder"},
	})
	return dialPageContext(dialCtx, f.p.dialSettings[dialCtx].Pages[0].PageID)
}

// draw moves the source one poll on and draws the tile on ctx.
func (f *parityFixture) draw(kind parityKind, ctx string) {
	// A poll of now, later than the last: a slow run must not make the
	// source look stale.
	if now := uint64(time.Now().UnixNano()); now > f.hw.pollTime {
		f.hw.pollTime = now
	} else {
		f.hw.pollTime++
	}
	f.p.invalidateSourceCache()
	switch kind.action() {
	case readingAction:
		f.p.refreshAction(readingAction, ctx)
	case compositeAction:
		f.p.updateCompositeTile(ctx)
	case derivedAction:
		f.p.updateDerivedTile(ctx)
	}
}

// keyImage is the last image the plugin sent to the key on ctx since the
// previous call.
func (f *parityFixture) keyImage(ctx string) []byte {
	f.t.Helper()
	var last []byte
	for _, ev := range f.rec.take() {
		if ev.Event != "setImage" || ev.Context != ctx {
			continue
		}
		data := ev.Payload.Image
		if i := strings.Index(data, ","); i >= 0 {
			data = data[i+1:]
		}
		b, err := base64.StdEncoding.DecodeString(data)
		if err != nil {
			f.t.Fatalf("image of %s: %v", ctx, err)
		}
		last = b
	}
	return last
}

// surfaceImage shows a tile of this kind with these options on a key or on a
// page, draws it three times and returns what it shows.
func (f *parityFixture) surfaceImage(kind parityKind, onPage bool, name string, value, key map[string]interface{}) []byte {
	return f.surfaceImageAfter(kind, onPage, name, value, key, 3)
}

func (f *parityFixture) surfaceImageAfter(kind parityKind, onPage bool, name string, value, key map[string]interface{}, draws int) []byte {
	f.t.Helper()
	settings := kind.settings(value, key)
	var ctx, dialCtx string
	if onPage {
		dialCtx = "dial-" + name
		ctx = f.showPage(kind, dialCtx, settings)
	} else {
		ctx = "key-" + name
		f.showKey(kind, ctx, settings)
		f.rec.take()
	}
	var b []byte
	for i := 0; i < draws; i++ {
		f.draw(kind, ctx)
	}
	if onPage {
		b = f.p.dialFullscreenImage(dialCtx, f.p.dialSettings[dialCtx].Pages[0].PageID)
	} else {
		b = f.keyImage(ctx)
	}
	if len(b) == 0 {
		f.t.Fatalf("the %s tile drew nothing (%s)", kind.name, name)
	}
	return b
}

func parityDecode(t *testing.T, b []byte) image.Image {
	t.Helper()
	im, err := png.Decode(bytes.NewReader(b))
	if err != nil {
		t.Fatal(err)
	}
	return im
}

// parityOption is one option of a Reading tile: what it is stored as, and
// the settings it is compared against when that is not the bare tile.
type parityOption struct {
	name  string
	ofKey bool // an option of the key as a whole, not of one value on it
	base  map[string]interface{}
	set   map[string]interface{}
	// with are options of the value that both sides carry, for an option
	// that only shows against them.
	with map[string]interface{}
	// draws is how often the tile draws before it is looked at, 3 when 0.
	draws int
}

// parityOptions are the options of a Reading tile that change what it draws.
func parityOptions() []parityOption {
	below := map[string]interface{}{"unitDisplay": "below"}
	return []parityOption{
		{name: "graphStyle", set: map[string]interface{}{"graphStyle": "soft"}},
		{name: "condensedFont", ofKey: true, set: map[string]interface{}{"condensedFont": true}},
		{name: "textShadow", ofKey: true, set: map[string]interface{}{"textShadow": true}, with: map[string]interface{}{"max": 22}, draws: 210},
		{name: "unitDisplay below", set: below},
		{name: "unitDisplay hidden", set: map[string]interface{}{"unitDisplay": "hidden"}},
		{name: "unitFontSize", base: below, set: map[string]interface{}{"unitDisplay": "below", "unitFontSize": 16}},
		{name: "unitOffset", base: below, set: map[string]interface{}{"unitDisplay": "below", "unitOffset": 5}},
		{name: "unitTextColor", base: below, set: map[string]interface{}{"unitDisplay": "below", "unitTextColor": "#ff0000"}},
		{name: "valueOffset", set: map[string]interface{}{"valueOffset": 6}},
		{name: "graphMode text", set: map[string]interface{}{"graphMode": "text"}},
		{name: "graphMode graph", set: map[string]interface{}{"graphMode": "graph"}},
		{name: "scaleMode auto", set: map[string]interface{}{"scaleMode": "auto"}},
		{name: "threshold text",
			base: map[string]interface{}{"thresholds": []interface{}{map[string]interface{}{"id": "t1", "name": "Hot", "enabled": true, "operator": ">=", "value": 1}}},
			set:  map[string]interface{}{"thresholds": []interface{}{map[string]interface{}{"id": "t1", "name": "Hot", "enabled": true, "operator": ">=", "value": 1, "text": "HOT"}}}},
		{name: "thresholds", set: map[string]interface{}{"thresholds": []interface{}{map[string]interface{}{
			"id": "t1", "name": "Hot", "enabled": true, "operator": ">=", "value": 1,
			"backgroundColor": "#700000", "foregroundColor": "#a00000", "highlightColor": "#ff0000", "valueTextColor": "#ffff00",
		}}}},
	}
}

// Every option of a Reading tile changes what every tile type draws, on a
// key and on a page of a dial.
func TestEveryTileTypeHonoursEveryOption(t *testing.T) {
	for _, kind := range parityKinds() {
		for _, onPage := range []bool{false, true} {
			where := "key"
			if onPage {
				where = "page"
			}
			for _, opt := range parityOptions() {
				kind, onPage, opt := kind, onPage, opt
				t.Run(kind.name+"/"+where+"/"+opt.name, func(t *testing.T) {
					f := newParityFixture(t)
					split := func(m map[string]interface{}) (value, key map[string]interface{}) {
						value = parityMerge(map[string]interface{}{}, opt.with)
						if opt.ofKey {
							return value, m
						}
						return parityMerge(value, m), nil
					}
					bv, bk := split(opt.base)
					sv, sk := split(opt.set)
					draws := opt.draws
					if draws == 0 {
						draws = 3
					}
					off := parityDecode(t, f.surfaceImageAfter(kind, onPage, "off", bv, bk, draws))
					on := parityDecode(t, f.surfaceImageAfter(kind, onPage, "on", sv, sk, draws))
					if n := differingPixels(off, on); n == 0 {
						t.Fatalf("%s changes nothing on a %s tile on a %s", opt.name, kind.name, where)
					}
				})
			}
		}
	}
}

// parityField is what the inspector sends for one option, and what the
// plugin stores for it.
type parityField struct {
	name    string
	ofKey   bool
	value   string
	checked bool
	want    interface{}
}

func parityFields() []parityField {
	return []parityField{
		{name: "graphStyle", value: "soft", want: "soft"},
		{name: "condensedFont", ofKey: true, checked: true, want: true},
		{name: "textShadow", ofKey: true, checked: true, want: true},
		{name: "unitDisplay", value: "below", want: "below"},
		{name: "unitFontSize", value: "9", want: 9.0},
		{name: "unitOffset", value: "3", want: 3.0},
		{name: "unitTextColor", value: "#ff0000", want: "#ff0000"},
		{name: "valueOffset", value: "4", want: 4.0},
		{name: "lineSpacing", ofKey: true, value: "1.4", want: 1.4},
		{name: "scaleMode", value: "auto", want: "auto"},
		{name: "showTitleWhenUnavailable", ofKey: true, checked: true, want: true},
		{name: "hideWhenZero", ofKey: true, checked: true, want: true},
		{name: "zeroHideDelaySeconds", ofKey: true, value: "30", want: 30.0},
		{name: "resetMinMaxOnPress", ofKey: true, checked: true, want: true},
		{name: "min", value: "5", want: 5.0},
		{name: "max", value: "50", want: 50.0},
		{name: "format", value: "%.1f", want: "%.1f"},
		{name: "divisor", value: "2", want: "2"},
		{name: "graphUnit", value: "MB", want: "MB"},
		{name: "graphHeightPct", value: "50", want: 50.0},
		{name: "graphLineThickness", value: "3", want: 3.0},
		{name: "textStroke", checked: true, want: true},
		{name: "textStrokeColor", value: "#112233", want: "#112233"},
		{name: "graphMode", value: "text", want: "text"},
		{name: "titleFontSize", value: "12", want: 12.0},
		{name: "valueFontSize", value: "13", want: 13.0},
	}
}

// storedSettings is what the plugin last stored for the tile on ctx.
func (f *parityFixture) storedSettings(kind parityKind, ctx string) map[string]interface{} {
	f.t.Helper()
	var v interface{}
	switch kind.action() {
	case readingAction:
		s, err := f.p.am.getSettings(ctx)
		if err != nil {
			f.t.Fatal(err)
		}
		v = &s
	case compositeAction:
		v = f.p.compositeSettings[ctx]
	case derivedAction:
		v = f.p.derivedSettings[ctx]
	}
	b, err := json.Marshal(v)
	if err != nil {
		f.t.Fatal(err)
	}
	var m map[string]interface{}
	if err := json.Unmarshal(b, &m); err != nil {
		f.t.Fatal(err)
	}
	return m
}

func (f *parityFixture) sendField(kind parityKind, ctx, key, value string, checked bool) {
	f.t.Helper()
	raw := parityRaw(f.t, map[string]interface{}{"sdpi_collection": map[string]interface{}{"key": key, "value": value, "checked": checked}})
	f.p.OnSendToPlugin(&streamdeck.EvSendToPlugin{Action: kind.action(), Context: ctx, Payload: raw})
}

// Every field the inspector of a Reading tile sends is taken and stored by
// every tile type.
func TestEveryTileTypeTakesEveryField(t *testing.T) {
	for _, kind := range parityKinds() {
		for _, field := range parityFields() {
			kind, field := kind, field
			t.Run(kind.name+"/"+field.name, func(t *testing.T) {
				f := newParityFixture(t)
				f.showKey(kind, "k", kind.settings(nil, nil))
				// The Display of a Composite slot is its mode.
				name := field.name
				if name == "graphMode" && kind.action() == compositeAction {
					name = "mode"
				}
				key := name
				if !field.ofKey {
					key = kind.field(name)
				}
				f.sendField(kind, "k", key, field.value, field.checked)
				got := kind.stored(f.storedSettings(kind, "k"), name, field.ofKey)
				if got != field.want {
					t.Fatalf("%s tile stores %s = %v after the inspector sent %q, want %v", kind.name, field.name, got, key, field.want)
				}
			})
		}
	}
}

// parityAlert is a tile of this kind with a threshold that is active on the
// values of the fixture.
func parityAlert(kind parityKind, extra map[string]interface{}) map[string]interface{} {
	threshold := parityMerge(map[string]interface{}{
		"id": "t1", "name": "Hot", "enabled": true, "operator": ">=", "value": 1, "text": "HOT",
		"backgroundColor": "#700000", "foregroundColor": "#a00000", "highlightColor": "#ff0000", "valueTextColor": "#ffff00",
	}, extra)
	return kind.settings(
		map[string]interface{}{"thresholds": []interface{}{threshold}},
		map[string]interface{}{"snoozeDurations": []interface{}{300000}},
	)
}

// A press on a key with an active alert snoozes it, for every tile type.
func TestKeyPressSnoozesOnEveryTileType(t *testing.T) {
	for _, kind := range parityKinds() {
		kind := kind
		t.Run(kind.name, func(t *testing.T) {
			f := newParityFixture(t)
			f.showKey(kind, "k", parityAlert(kind, nil))
			f.draw(kind, "k")
			f.p.OnKeyDown(&streamdeck.EvKeyDown{Action: kind.action(), Context: "k"})
			if _, snoozed := f.p.currentThresholdSnooze("k", time.Now()); !snoozed {
				t.Fatalf("a press on a %s tile with an active alert does not snooze it", kind.name)
			}
		})
	}
}

// A tap on a page of a dial snoozes the alert of that page, for every tile type.
func TestTapSnoozesOnEveryPageKind(t *testing.T) {
	for _, kind := range parityKinds() {
		kind := kind
		t.Run(kind.name, func(t *testing.T) {
			f := newParityFixture(t)
			ctx := f.showPage(kind, "dl", parityAlert(kind, nil))
			f.draw(kind, ctx)
			tapDial(f.p, "dl")
			if _, snoozed := f.p.currentThresholdSnooze(ctx, time.Now()); !snoozed {
				t.Fatalf("a tap on a %s page with an active alert does not snooze it", kind.name)
			}
		})
	}
}

// A threshold with Bring to front makes its page the active one, for every
// tile type.
func TestBringToFrontOnEveryPageKind(t *testing.T) {
	for _, kind := range parityKinds() {
		kind := kind
		t.Run(kind.name, func(t *testing.T) {
			f := newParityFixture(t)
			quiet := map[string]interface{}{"sensorUid": localUID, "readingId": "1", "isValid": true, "max": 100}
			alert := parityAlert(kind, map[string]interface{}{"bringToFront": true})
			page := map[string]interface{}{"action": kind.pageKind, "tile": alert}
			if kind.pageKind == pageKindReading {
				page = alert
			}
			raw := parityRaw(t, map[string]interface{}{"pages": []interface{}{quiet, page}})
			f.p.handleDialWillAppear(&streamdeck.EvWillAppear{
				Action: dialAction, Context: "dl",
				Payload: streamdeck.EvWillAppearPayload{Settings: raw, Controller: "Encoder"},
			})
			f.hw.pollTime = uint64(time.Now().UnixNano())
			tickDial(f.p, "dl")
			if got := f.p.dialSettings["dl"].ActiveIndex; got != 1 {
				t.Fatalf("the %s page with an alert that brings to front is not the active page (active %d)", kind.name, got)
			}
		})
	}
}

// A tile that shows its title while it waits for data does so for every
// tile type: the key gets an image of its own and not the placeholder.
func TestWaitingTitleOnEveryTileType(t *testing.T) {
	for _, kind := range parityKinds() {
		kind := kind
		t.Run(kind.name, func(t *testing.T) {
			f := newParityFixture(t)
			f.hw.pollTime = uint64(time.Now().Add(-time.Hour).UnixNano()) // the source is stale
			f.p.invalidateSourceCache()
			f.showKey(kind, "k", kind.settings(nil, map[string]interface{}{"showTitleWhenUnavailable": true}))
			f.p.invalidateSourceCache()
			switch kind.action() {
			case readingAction:
				f.p.refreshAction(readingAction, "k")
			case compositeAction:
				f.p.updateCompositeTile("k")
			case derivedAction:
				f.p.updateDerivedTile("k")
			}
			b := f.keyImage("k")
			if len(b) == 0 || string(b) == string(f.p.placeholderImage) {
				t.Fatalf("a waiting %s tile with Waiting title shows the placeholder, not its title", kind.name)
			}
		})
	}
}

// Composite and Derived tiles that use none of the options they did not have
// before look as they did. The images in testdata were drawn by the code as
// it was before these tile types got the options of the Reading tile.
func TestTilesWithoutNewOptionsLookAsBefore(t *testing.T) {
	for _, kind := range parityKinds() {
		for _, onPage := range []bool{false, true} {
			where := "key"
			if onPage {
				where = "page"
			}
			kind, onPage := kind, onPage
			t.Run(kind.name+"/"+where, func(t *testing.T) {
				f := newParityFixture(t)
				got := f.surfaceImage(kind, onPage, "plain", nil, nil)
				path := filepath.Join("testdata", "parity_"+kind.name+"_"+where+".png")
				if os.Getenv("SDPLUGIN_WRITE_PARITY") != "" {
					if err := os.WriteFile(path, got, 0o644); err != nil {
						t.Fatal(err)
					}
					return
				}
				want, err := os.ReadFile(path)
				if err != nil {
					t.Fatal(err)
				}
				if n := differingPixels(parityDecode(t, got), parityDecode(t, want)); n != 0 {
					t.Fatalf("%d pixels differ from the %s tile on a %s as it was drawn before", n, kind.name, where)
				}
			})
		}
	}
}

// A favorite goes into a slot of every tile type that has slots, and the
// inspector of such a tile is told the favorites and whether the source can
// reset its MIN/MAX, as the inspector of a Reading tile is.
func TestFavoritesAndResetReachEveryTileWithSlots(t *testing.T) {
	for _, kind := range parityKinds() {
		if kind.action() == readingAction {
			continue
		}
		kind := kind
		t.Run(kind.name, func(t *testing.T) {
			f := newParityFixture(t)
			f.p.globalSettings.FavoriteReadings = []favoriteReading{{ID: "fav1", SensorUID: localUID, ReadingID: 3, ReadingLabel: "Download"}}
			f.showKey(kind, "k", kind.settings(nil, nil))
			f.sendField(kind, "k", "slot1_applyFavorite", "fav1", false)
			slots, _ := f.storedSettings(kind, "k")["slots"].([]interface{})
			slot, _ := slots[1].(map[string]interface{})
			if slot["readingId"] != "3" || slot["readingLabel"] != "Download" {
				t.Fatalf("slot 2 of a %s tile after a favorite was applied: reading %v %q, want 3 Download", kind.name, slot["readingId"], slot["readingLabel"])
			}

			f.rec.take()
			f.p.OnPropertyInspectorConnected(&streamdeck.EvSendToPlugin{Action: kind.action(), Context: "k"})
			told := map[string]bool{}
			for _, ev := range f.rec.take() {
				if ev.Event != "sendToPropertyInspector" {
					continue
				}
				if ev.Payload.Favorites != nil {
					told["favorites"] = true
				}
				if ev.Payload.ResetSupported != nil {
					told["resetSupported"] = true
				}
			}
			for _, want := range []string{"favorites", "resetSupported"} {
				if !told[want] {
					t.Errorf("the inspector of a %s tile is not told %s", kind.name, want)
				}
			}
		})
	}
}

// Every field of a threshold the inspector sends is stored, for every tile
// type.
func TestInspectorSetsEveryThresholdFieldOnEveryTileType(t *testing.T) {
	fields := []struct {
		key, stored, value string
		checked            bool
		want               interface{}
	}{
		{"thresholdName", "name", "Warm", false, "Warm"},
		{"thresholdText", "text", "WARM", false, "WARM"},
		{"thresholdOperator", "operator", "<=", false, "<="},
		{"thresholdValue", "value", "42", false, 42.0},
		{"thresholdHysteresis", "hysteresis", "2", false, 2.0},
		{"thresholdDwellMs", "dwellMs", "500", false, 500.0},
		{"thresholdCooldownMs", "cooldownMs", "700", false, 700.0},
		{"thresholdSticky", "sticky", "", true, true},
		{"thresholdBringToFront", "bringToFront", "true", true, true},
		{"thresholdTextColor", "textColor", "#010203", false, "#010203"},
		{"thresholdBackgroundColor", "backgroundColor", "#040506", false, "#040506"},
		{"thresholdForegroundColor", "foregroundColor", "#070809", false, "#070809"},
		{"thresholdHighlightColor", "highlightColor", "#0a0b0c", false, "#0a0b0c"},
		{"thresholdValueTextColor", "valueTextColor", "#0d0e0f", false, "#0d0e0f"},
		{"thresholdEnabled", "enabled", "", false, false},
	}
	for _, kind := range parityKinds() {
		for _, field := range fields {
			kind, field := kind, field
			t.Run(kind.name+"/"+field.key, func(t *testing.T) {
				f := newParityFixture(t)
				f.showKey(kind, "k", parityAlert(kind, nil))
				raw := parityRaw(t, map[string]interface{}{"sdpi_collection": map[string]interface{}{
					"key": kind.field(field.key), "thresholdId": "t1", "value": field.value, "checked": field.checked,
				}})
				f.p.OnSendToPlugin(&streamdeck.EvSendToPlugin{Action: kind.action(), Context: "k", Payload: raw})
				thresholds, _ := kind.stored(f.storedSettings(kind, "k"), "thresholds", false).([]interface{})
				if len(thresholds) != 1 {
					t.Fatalf("the %s tile has %d thresholds, want 1", kind.name, len(thresholds))
				}
				th, _ := thresholds[0].(map[string]interface{})
				got := th[field.stored]
				if got == nil && field.want == false {
					got = false
				}
				if got != field.want {
					t.Fatalf("the %s tile stores %s = %v after the inspector sent %s, want %v", kind.name, field.stored, th[field.stored], field.key, field.want)
				}
			})
		}
	}
}

// The inspector adds a threshold and takes it away again, for every tile type.
func TestInspectorAddsAndRemovesAThresholdOnEveryTileType(t *testing.T) {
	for _, kind := range parityKinds() {
		kind := kind
		t.Run(kind.name, func(t *testing.T) {
			f := newParityFixture(t)
			f.showKey(kind, "k", kind.settings(nil, nil))
			f.sendField(kind, "k", kind.field("addThreshold"), "Warm", false)
			thresholds, _ := kind.stored(f.storedSettings(kind, "k"), "thresholds", false).([]interface{})
			if len(thresholds) != 1 {
				t.Fatalf("the %s tile has %d thresholds after the inspector added one", kind.name, len(thresholds))
			}
			th, _ := thresholds[0].(map[string]interface{})
			if th["name"] != "Warm" {
				t.Fatalf("the added threshold of the %s tile is named %v", kind.name, th["name"])
			}
			id, _ := th["id"].(string)
			raw := parityRaw(t, map[string]interface{}{"sdpi_collection": map[string]interface{}{"key": kind.field("removeThreshold"), "thresholdId": id}})
			f.p.OnSendToPlugin(&streamdeck.EvSendToPlugin{Action: kind.action(), Context: "k", Payload: raw})
			thresholds, _ = kind.stored(f.storedSettings(kind, "k"), "thresholds", false).([]interface{})
			if len(thresholds) != 0 {
				t.Fatalf("the %s tile has %d thresholds after the inspector removed its only one", kind.name, len(thresholds))
			}
		})
	}
}

// A snoozed alert says so on the tile, for every tile type: the tile does
// not look like one that has no alert at all.
func TestSnoozeShowsOnEveryTileType(t *testing.T) {
	for _, kind := range parityKinds() {
		kind := kind
		t.Run(kind.name, func(t *testing.T) {
			f := newParityFixture(t)
			quiet := kind.settings(nil, nil)
			f.showKey(kind, "quiet", quiet)
			f.rec.take()
			// As many draws as the snoozed tile gets, so the graphs are alike.
			f.draw(kind, "quiet")
			f.draw(kind, "quiet")
			f.draw(kind, "quiet")
			plain := parityDecode(t, f.keyImage("quiet"))

			f.showKey(kind, "k", parityAlert(kind, map[string]interface{}{
				"text": "", "backgroundColor": "", "foregroundColor": "", "highlightColor": "", "valueTextColor": "",
			}))
			// The press draws the tile once itself: three draws in all.
			f.draw(kind, "k")
			f.p.OnKeyDown(&streamdeck.EvKeyDown{Action: kind.action(), Context: "k"})
			f.rec.take()
			f.draw(kind, "k")
			b := f.keyImage("k")
			if len(b) == 0 {
				t.Fatalf("the snoozed %s tile drew nothing", kind.name)
			}
			if n := differingPixels(plain, parityDecode(t, b)); n == 0 {
				t.Fatalf("a snoozed %s tile looks like a tile without an alert: it does not say that it is snoozed", kind.name)
			}
		})
	}
}

// A tile whose alert ended looks as a tile that never had one, for every
// tile type.
func TestTileLooksAsBeforeWhenItsAlertEnds(t *testing.T) {
	for _, kind := range parityKinds() {
		kind := kind
		t.Run(kind.name, func(t *testing.T) {
			f := newParityFixture(t)
			f.showKey(kind, "quiet", kind.settings(nil, nil))
			f.rec.take()
			for i := 0; i < 3; i++ {
				f.draw(kind, "quiet")
			}
			plain := parityDecode(t, f.keyImage("quiet"))

			f.showKey(kind, "k", parityAlert(kind, nil))
			f.draw(kind, "k")
			// The inspector turns the threshold off, which draws the tile once.
			raw := parityRaw(t, map[string]interface{}{"sdpi_collection": map[string]interface{}{
				"key": kind.field("thresholdEnabled"), "thresholdId": "t1", "checked": false,
			}})
			f.p.OnSendToPlugin(&streamdeck.EvSendToPlugin{Action: kind.action(), Context: "k", Payload: raw})
			f.rec.take()
			f.draw(kind, "k")
			got := f.keyImage("k")
			if len(got) == 0 {
				t.Fatalf("the %s tile drew nothing after its alert ended", kind.name)
			}
			if n := differingPixels(plain, parityDecode(t, got)); n != 0 {
				t.Fatalf("%d pixels of a %s tile differ from a tile without an alert after its alert ended", n, kind.name)
			}
		})
	}
}

// A tile that fades to its title after zero readings starts to count when
// what it shows is zero, for every tile type.
func TestIdleTitleCountsOnEveryTileType(t *testing.T) {
	for _, kind := range parityKinds() {
		kind := kind
		t.Run(kind.name, func(t *testing.T) {
			f := newParityFixture(t)
			settings := kind.settings(nil, map[string]interface{}{"hideWhenZero": true})
			// Every reading of the tile is the one that reads zero.
			settings["readingId"] = "4"
			if slots, ok := settings["slots"].([]interface{}); ok {
				for _, slot := range slots {
					slot.(map[string]interface{})["readingId"] = "4"
				}
			}
			f.showKey(kind, "k", settings)
			f.draw(kind, "k")
			f.p.mu.RLock()
			z := f.p.zeroTiles["k"]
			counting := z != nil && !z.since.IsZero()
			f.p.mu.RUnlock()
			if !counting {
				t.Fatalf("a %s tile with Idle title that shows zero does not start to count towards its fade", kind.name)
			}
		})
	}
}

// resetProduct is the product of the tests, with a source that can reset
// MIN/MAX and notes for which readings it was asked to.
type resetProduct struct {
	Product
	mu    sync.Mutex
	reset []int32
}

func (r *resetProduct) ResetSupported() bool { return true }
func (r *resetProduct) ResetMinMax(_ *Plugin, _ string, readingID int32) error {
	r.mu.Lock()
	r.reset = append(r.reset, readingID)
	r.mu.Unlock()
	return nil
}

// A press on a tile with Reset on press resets the MIN/MAX of every reading
// the tile shows, for every tile type.
func TestKeyPressResetsEveryReadingOfEveryTileType(t *testing.T) {
	want := map[string][]int32{"reading": {1}, "derived": {1, 2}, "composite": {1, 2}}
	for _, kind := range parityKinds() {
		kind := kind
		t.Run(kind.name, func(t *testing.T) {
			rp := &resetProduct{Product: product}
			old := product
			product = rp
			defer func() { product = old }()

			f := newParityFixture(t)
			f.showKey(kind, "k", kind.settings(nil, map[string]interface{}{"resetMinMaxOnPress": true}))
			f.draw(kind, "k")
			f.p.OnKeyDown(&streamdeck.EvKeyDown{Action: kind.action(), Context: "k"})
			deadline := time.Now().Add(2 * time.Second)
			for {
				rp.mu.Lock()
				got := append([]int32(nil), rp.reset...)
				rp.mu.Unlock()
				f.p.mu.RLock()
				_, cleared := f.p.scaleResetAfter["k"]
				f.p.mu.RUnlock()
				if len(got) == len(want[kind.name]) && cleared {
					for i := range got {
						if got[i] != want[kind.name][i] {
							t.Fatalf("a press on a %s tile reset the readings %v, want %v", kind.name, got, want[kind.name])
						}
					}
					return
				}
				if time.Now().After(deadline) {
					t.Fatalf("a press on a %s tile reset the readings %v (graph cleared: %v), want %v and the graph cleared", kind.name, got, cleared, want[kind.name])
				}
				time.Sleep(5 * time.Millisecond)
			}
		})
	}
}

// The inspector turns a global threshold off for a tile and on again, for
// every tile type.
func TestInspectorSuppressesAGlobalThresholdOnEveryTileType(t *testing.T) {
	for _, kind := range parityKinds() {
		kind := kind
		t.Run(kind.name, func(t *testing.T) {
			f := newParityFixture(t)
			f.showKey(kind, "k", kind.settings(nil, nil))
			f.sendField(kind, "k", kind.field("suppressGlobal"), "g1", false)
			ids, _ := kind.stored(f.storedSettings(kind, "k"), "suppressedGlobalIDs", false).([]interface{})
			if len(ids) != 1 || ids[0] != "g1" {
				t.Fatalf("the %s tile stores the suppressed global thresholds %v, want [g1]", kind.name, ids)
			}
			f.sendField(kind, "k", kind.field("unsuppressGlobal"), "g1", false)
			ids, _ = kind.stored(f.storedSettings(kind, "k"), "suppressedGlobalIDs", false).([]interface{})
			if len(ids) != 0 {
				t.Fatalf("the %s tile still suppresses %v after the inspector turned the global threshold on again", kind.name, ids)
			}
		})
	}
}

// A Global Threshold limited to a reading type applies to a tile whose reading
// has that type, as its bridge names it, and to no other. The type here,
// "Humidity", is one only this bridge knows: the core compares names and has
// no list of its own. On a key and on a page of a dial, for every tile type.
func TestGlobalThresholdOfATypeOfTheBridgeOnEveryTileType(t *testing.T) {
	global := func(readingType string) []Threshold {
		return []Threshold{{ID: "g1", Name: "Damp", Enabled: true, Operator: ">=", Value: 1, ReadingType: readingType}}
	}
	cases := []struct {
		readingType string
		alert       bool
	}{
		{"Humidity", true}, // the type of the readings these tiles show
		{"", true},         // all types
		{"Flow", false},    // a type of the bridge, of another reading
		{"Temp", false},    // a type this bridge does not have
		{"None", false},
	}
	for _, kind := range parityKinds() {
		kind := kind
		for _, c := range cases {
			c := c
			snooze := map[string]interface{}{"snoozeDurations": []interface{}{300000}}
			t.Run(kind.name+"/key/"+c.readingType, func(t *testing.T) {
				f := newParityFixture(t)
				f.p.globalSettings.GlobalThresholds = global(c.readingType)
				f.showKey(kind, "k", kind.settings(nil, snooze))
				f.draw(kind, "k")
				f.p.OnKeyDown(&streamdeck.EvKeyDown{Action: kind.action(), Context: "k"})
				if _, snoozed := f.p.currentThresholdSnooze("k", time.Now()); snoozed != c.alert {
					t.Fatalf("a %s tile of type Humidity with a Global Threshold for %q: alert %v, want %v", kind.name, c.readingType, snoozed, c.alert)
				}
			})
			t.Run(kind.name+"/page/"+c.readingType, func(t *testing.T) {
				f := newParityFixture(t)
				f.p.globalSettings.GlobalThresholds = global(c.readingType)
				ctx := f.showPage(kind, "dl", kind.settings(nil, snooze))
				f.draw(kind, ctx)
				tapDial(f.p, "dl")
				if _, snoozed := f.p.currentThresholdSnooze(ctx, time.Now()); snoozed != c.alert {
					t.Fatalf("a %s page of type Humidity with a Global Threshold for %q: alert %v, want %v", kind.name, c.readingType, snoozed, c.alert)
				}
			})
		}
	}
}

// The Favorites section of a slot does what the one of a Reading tile does:
// Save Current stores the reading of the slot as a favorite, a second press
// removes it again, Delete removes the chosen favorite. Every change reaches
// the inspector as the new list, with the category of each favorite.
func TestSlotFavoritesSaveAndRemoveOnEveryTileWithSlots(t *testing.T) {
	for _, kind := range parityKinds() {
		if kind.action() == readingAction {
			continue
		}
		kind := kind
		t.Run(kind.name, func(t *testing.T) {
			f := newParityFixture(t)
			f.showKey(kind, "k", kind.settings(nil, nil))
			slots, _ := f.storedSettings(kind, "k")["slots"].([]interface{})
			slot, _ := slots[0].(map[string]interface{})
			uid, _ := slot["sensorUid"].(string)
			if uid == "" {
				t.Fatalf("slot 1 of the %s fixture has no sensor", kind.name)
			}

			told := func() (int, bool) {
				n, seen := 0, false
				for _, ev := range f.rec.take() {
					if ev.Event != "sendToPropertyInspector" || ev.Payload.Favorites == nil {
						continue
					}
					var favs []favoriteReading
					if err := json.Unmarshal(ev.Payload.Favorites, &favs); err != nil {
						t.Fatalf("favorites sent to the inspector: %v", err)
					}
					n, seen = len(favs), true
					for _, fav := range favs {
						if fav.Category == "" {
							t.Errorf("favorite %s reaches the inspector without a category", fav.ID)
						}
					}
				}
				return n, seen
			}
			saved := func() []favoriteReading {
				f.p.mu.RLock()
				defer f.p.mu.RUnlock()
				return append([]favoriteReading(nil), f.p.globalSettings.FavoriteReadings...)
			}

			f.rec.take()
			f.sendField(kind, "k", "slot0_toggleFavoriteCurrent", "toggle", false)
			if favs := saved(); len(favs) != 1 || favs[0].SensorUID != uid {
				t.Fatalf("Save Current on slot 1 of a %s tile: favorites %+v, want the reading of the slot (%s)", kind.name, favs, uid)
			}
			if n, seen := told(); !seen || n != 1 {
				t.Errorf("after Save Current the inspector of a %s tile is told %d favorites (told: %v), want 1", kind.name, n, seen)
			}

			f.sendField(kind, "k", "slot0_toggleFavoriteCurrent", "toggle", false)
			if favs := saved(); len(favs) != 0 {
				t.Fatalf("a second press on slot 1 of a %s tile leaves %d favorites, want none", kind.name, len(favs))
			}
			if n, seen := told(); !seen || n != 0 {
				t.Errorf("after the second press the inspector of a %s tile is told %d favorites (told: %v), want 0", kind.name, n, seen)
			}

			f.sendField(kind, "k", "slot0_toggleFavoriteCurrent", "toggle", false)
			id := saved()[0].ID
			f.rec.take()
			f.sendField(kind, "k", "slot1_removeFavorite", id, false)
			if favs := saved(); len(favs) != 0 {
				t.Fatalf("Delete on slot 2 of a %s tile leaves %d favorites, want none", kind.name, len(favs))
			}
			if n, seen := told(); !seen || n != 0 {
				t.Errorf("after Delete the inspector of a %s tile is told %d favorites (told: %v), want 0", kind.name, n, seen)
			}
		})
	}
}

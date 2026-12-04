package plugin

import (
	"strings"
	"testing"

	"github.com/moeilijk/streamdeck-core/streamdeck"
)

func (f *tileFixture) dial(ctx string, uids ...string) {
	settings := &dialActionSettings{}
	for _, uid := range uids {
		settings.Pages = append(settings.Pages, actionSettings{SensorUID: uid, ReadingID: 1, IsValid: true, Min: 0, Max: 100})
	}
	state := &dialState{}
	for i := range settings.Pages {
		state.graphs = append(state.graphs, newDialGraph(&settings.Pages[i]))
	}
	f.p.dialSettings[ctx] = settings
	f.p.dialStates[ctx] = state
}

// A Derived tile on a remote source has the inspector on the error while
// that source is out, whether the local machine is there or not.
func TestDerivedInspectorFollowsTheSourcesOfTheTile(t *testing.T) {
	f := newTileFixture(t)
	f.derived("d", remoteUID, remoteUID)

	f.poll(true, true)
	f.p.updateDerivedTile("d")
	f.expectPI("both polling")

	f.poll(true, false)
	f.p.updateDerivedTile("d")
	f.expectPI("remote gone, local polling", "pi-error")

	f.poll(false, false)
	f.p.updateDerivedTile("d")
	f.expectPI("local gone too")

	f.poll(false, true)
	f.p.updateDerivedTile("d")
	f.expectPI("remote back, local not", "pi-show-ui")
}

// A dial has the inspector on the error while none of its pages has a
// source that answers. One page with a source is enough to keep it open.
func TestDialInspectorFollowsTheSourcesOfItsPages(t *testing.T) {
	f := newTileFixture(t)
	f.dial("dl", remoteUID)

	f.poll(true, true)
	f.p.updateDialFeedback("dl")
	f.expectPI("both polling")

	f.poll(true, false)
	f.p.updateDialFeedback("dl")
	f.expectPI("remote gone, local polling", "pi-error")

	f.p.updateDialFeedback("dl")
	f.expectPI("remote still gone")

	f.poll(true, true)
	f.p.updateDialFeedback("dl")
	f.expectPI("remote back", "pi-show-ui")

	mixed := newTileFixture(t)
	mixed.dial("dl", localUID, remoteUID)
	mixed.poll(true, false)
	mixed.p.updateDialFeedback("dl")
	mixed.expectPI("one page has its source")
}

// The error of a tile carries the sources the tile can be moved to, each
// with whether it is there, and the sensors of the tile. A source the
// backend does not list is in the list as not available.
func TestTileErrorStatusListsTheSourcesAndSensors(t *testing.T) {
	f := newTileFixture(t)
	f.poll(true, false)

	status := f.p.tileErrorStatus([]string{remoteUID, "", "remote7::/cpu"})
	if !status.Error || strings.Join(status.SensorUIDs, ",") != remoteUID+",remote7::/cpu" {
		t.Fatalf("status = %+v, want the error with the two sensors of the tile", status)
	}
	got := map[string]bool{}
	for _, src := range status.Sources {
		got[src.ID] = src.Available
	}
	if len(got) != 3 || !got[""] || got["remote0"] || got["remote7"] {
		t.Fatalf("sources = %+v, want the local machine available, remote0 and remote7 not", status.Sources)
	}
}

// An inspector that opens on a tile whose sources are out is sent the error
// at once. Opened again after the tile was moved to a source that answers,
// it is taken off the error.
func TestTileInspectorOpensOnTheError(t *testing.T) {
	for _, action := range []string{compositeAction, derivedAction, dialAction} {
		t.Run(action, func(t *testing.T) {
			f := newTileFixture(t)
			f.poll(true, false)
			piError := false

			if f.p.openTilePI(action, "ctx", &piError, []string{remoteUID}, nil) {
				t.Fatal("the inspector must not be sent its lists")
			}
			f.expectPI("opened with the source out", "pi-error")
			if !piError {
				t.Fatal("the tile must remember that its inspector shows the error")
			}

			if !f.p.openTilePI(action, "ctx", &piError, []string{localUID}, nil) {
				t.Fatal("the inspector must be sent its lists")
			}
			var cleared bool
			for _, ev := range f.rec.take() {
				if ev.Event == "sendToPropertyInspector" && ev.Payload.Error != nil && !*ev.Payload.Error {
					cleared = true
				}
			}
			if !cleared || piError {
				t.Fatalf("the inspector must be taken off the error (cleared=%v, piError=%v)", cleared, piError)
			}

			if !f.p.openTilePI(action, "ctx", &piError, []string{localUID}, nil) {
				t.Fatal("the inspector must be sent its lists")
			}
			f.expectPI("opened with the source there")
		})
	}
}

// The inspector of a Composite tile that connects while the sources of the
// tile are out gets the error, with the sensors of the tile.
func TestCompositeInspectorConnectsOnTheError(t *testing.T) {
	f := newTileFixture(t)
	f.composite("c", remoteUID)
	f.poll(true, false)

	f.p.handleCompositePropertyInspectorConnected(&streamdeck.EvSendToPlugin{Action: compositeAction, Context: "c"})

	events := f.rec.take()
	if len(events) != 1 || events[0].Payload.Error == nil || !*events[0].Payload.Error {
		t.Fatalf("the inspector was sent %+v, want the error alone", events)
	}
	if !f.p.compositeStates["c"].piError {
		t.Fatal("the tile must remember that its inspector shows the error")
	}
}

// "Tile source" on the error screen of a dial moves every page, and the
// slots of a page from a Derived preset, to the chosen source.
func TestSetTileSourceMovesThePagesOfADial(t *testing.T) {
	f := newTileFixture(t)
	f.dial("dl", remoteUID, remoteUID)
	page := &f.p.dialSettings["dl"].Pages[1]
	page.SensorUID = ""
	page.Derived = &derivedSource{SlotCount: 2, Formula: "sum"}
	page.Derived.Slots[0] = derivedSlotSettings{SensorUID: remoteUID, ReadingID: 1, IsValid: true}
	page.Derived.Slots[1] = derivedSlotSettings{SensorUID: "remote7::/gpu", ReadingID: 1, IsValid: true}
	f.poll(true, false)

	f.p.setTileSource(dialAction, "dl", "")

	pages := f.p.dialSettings["dl"].Pages
	got := []string{pages[0].SensorUID, pages[1].Derived.Slots[0].SensorUID, pages[1].Derived.Slots[1].SensorUID}
	if strings.Join(got, ",") != "/cpu,/cpu,/gpu" {
		t.Fatalf("sensors after the move = %v, want them on the local machine", got)
	}
	var stored bool
	for _, ev := range f.rec.take() {
		if ev.Event == "setSettings" {
			stored = true
		}
	}
	if !stored {
		t.Fatal("the moved pages must be stored")
	}
}

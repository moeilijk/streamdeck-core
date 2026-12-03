package plugin

import (
	"image/color"
	"strings"
	"testing"

	"github.com/moeilijk/streamdeck-core/graph"
)

func (f *tileFixture) reading(ctx, uid string, readingID int32) *actionData {
	black := &color.RGBA{0, 0, 0, 255}
	if f.p.graphs == nil {
		f.p.graphs = map[string]*graph.Graph{}
	}
	f.p.graphs[ctx] = graph.NewGraph(tileWidth, tileHeight, 0, 100, black, black, black)
	return &actionData{action: readingAction, context: ctx, settings: &actionSettings{SensorUID: uid, ReadingID: readingID, IsValid: true, Min: 0, Max: 100}}
}

// expectPI compares what the inspector was sent since the last check with a
// list of "pi-error" and "pi-show-ui".
func (f *tileFixture) expectPI(step string, want ...string) {
	f.t.Helper()
	var got []string
	for _, ev := range f.rec.take() {
		switch {
		case ev.Event != "sendToPropertyInspector":
		case ev.Payload.Error != nil && *ev.Payload.Error:
			got = append(got, "pi-error")
		case ev.Payload.Message == "show_ui":
			got = append(got, "pi-show-ui")
		default:
			got = append(got, "pi-other")
		}
	}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		f.t.Fatalf("%s: the inspector was sent %v, want %v", step, got, want)
	}
}

// The inspector of a Reading tile is closed off only while the primary
// source is out, as for a Composite or Derived tile.
func TestReadingInspectorFollowsPrimarySource(t *testing.T) {
	f := newTileFixture(t)
	d := f.reading("r", localUID, 1)

	f.poll(true, true)
	f.p.updateTiles(d)
	f.expectPI("source polling")

	f.poll(false, true)
	f.p.updateTiles(d)
	f.expectPI("source gone", "pi-error")

	f.p.updateTiles(d)
	f.expectPI("source still gone")

	f.poll(true, true)
	f.p.updateTiles(d)
	f.expectPI("source back", "pi-show-ui")
}

// A tile on a remote source that is gone shows that on the key. Its
// inspector stays open, so the tile can be pointed at another source.
func TestReadingInspectorStaysOpenWhenARemoteSourceIsGone(t *testing.T) {
	f := newTileFixture(t)
	d := f.reading("r", remoteUID, 1)

	f.poll(true, true)
	f.p.updateTiles(d)
	f.expectPI("both polling")

	f.poll(true, false)
	f.p.updateTiles(d)
	f.expectPI("remote gone")

	f.poll(true, false)
	f.p.updateTiles(d)
	f.expectPI("remote still gone")

	f.poll(false, false)
	f.p.updateTiles(d)
	f.expectPI("primary gone too", "pi-error")

	f.poll(true, false)
	f.p.updateTiles(d)
	f.expectPI("primary back, remote not", "pi-show-ui")
}

// A tile on a sensor or reading its source no longer offers shows that on
// the key. Its inspector stays open, so another reading can be chosen, and
// it is not sent a message on every pass.
func TestReadingInspectorStaysOpenWhenTheReadingIsGone(t *testing.T) {
	f := newTileFixture(t)
	d := f.reading("r", localUID, 99)

	for _, step := range []string{"first pass", "second pass", "third pass"} {
		f.poll(true, true)
		f.p.updateTiles(d)
		for _, ev := range f.rec.take() {
			if ev.Event == "sendToPropertyInspector" {
				t.Fatalf("%s: the inspector was sent %+v", step, ev.Payload)
			}
		}
	}
	if !d.settings.InErrorState {
		t.Fatal("the tile must be in its error state")
	}
}

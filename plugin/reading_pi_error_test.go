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
	return &actionData{action: readingAction, context: ctx, settings: &actionSettings{valueOptions: valueOptions{Min: 0, Max: 100}, SensorUID: uid, ReadingID: readingID, IsValid: true}}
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

// The inspector of a Reading tile on the local machine shows the error
// while the local source is out. A remote source that is out does not
// concern it.
func TestReadingInspectorFollowsTheSourceOfALocalTile(t *testing.T) {
	f := newTileFixture(t)
	d := f.reading("r", localUID, 1)

	f.poll(true, true)
	f.p.updateTiles(d)
	f.expectPI("source polling")

	f.poll(true, false)
	f.p.updateTiles(d)
	f.expectPI("remote gone")

	f.poll(false, true)
	f.p.updateTiles(d)
	f.expectPI("source gone", "pi-error")

	f.p.updateTiles(d)
	f.expectPI("source still gone")

	f.poll(true, true)
	f.p.updateTiles(d)
	f.expectPI("source back", "pi-show-ui")
}

// The inspector of a Reading tile on a remote source shows the error while
// that source is out, whether the local machine is there or not.
func TestReadingInspectorFollowsTheSourceOfARemoteTile(t *testing.T) {
	f := newTileFixture(t)
	d := f.reading("r", remoteUID, 1)

	f.poll(true, true)
	f.p.updateTiles(d)
	f.expectPI("both polling")

	f.poll(true, false)
	f.p.updateTiles(d)
	f.expectPI("remote gone", "pi-error")

	f.poll(false, false)
	f.p.updateTiles(d)
	f.expectPI("primary gone too")

	f.poll(false, true)
	f.p.updateTiles(d)
	f.expectPI("remote back, primary not", "pi-show-ui")
}

// The error of a tile carries the sources the tile can be moved to, each
// with whether it is there, and the sensor of the tile.
func TestReadingErrorStatusListsTheSources(t *testing.T) {
	f := newTileFixture(t)
	f.poll(true, false)

	status := f.p.readingErrorStatus(remoteUID)
	if !status.Error || status.SensorUID != remoteUID {
		t.Fatalf("status = %+v, want the error with the sensor of the tile", status)
	}
	got := map[string]bool{}
	for _, src := range status.Sources {
		got[src.ID] = src.Available
	}
	if len(got) != 2 || !got[""] || got["remote0"] {
		t.Fatalf("sources = %+v, want the local machine available and remote0 not", status.Sources)
	}
}

// A remote source the backend no longer lists is still in the list of its
// tile, as not available: the choice then shows where the tile is.
func TestReadingErrorStatusKeepsAnUnlistedSource(t *testing.T) {
	f := newTileFixture(t)
	f.poll(true, true)

	status := f.p.readingErrorStatus("remote7::/cpu")
	var found *evSendCatalogSource
	for i := range status.Sources {
		if status.Sources[i].ID == "remote7" {
			found = &status.Sources[i]
		}
	}
	if found == nil || found.Available {
		t.Fatalf("sources = %+v, want remote7 listed as not available", status.Sources)
	}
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

// A backend that reaches nothing lists no source. The tile on a remote
// source is then still offered the local machine and its own source.
func TestSourcesWithTileSourceWhenNothingIsListed(t *testing.T) {
	got := sourcesWithTileSource(nil, "remote0")
	if len(got) != 2 || got[0].ID != "" || got[1].ID != "remote0" || got[0].Available || got[1].Available {
		t.Fatalf("sources = %+v, want the local machine and remote0, both not available", got)
	}
	if local := sourcesWithTileSource(nil, ""); len(local) != 1 || local[0].ID != "" {
		t.Fatalf("sources of a local tile = %+v, want the local machine alone", local)
	}
}

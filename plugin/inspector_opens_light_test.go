package plugin

import (
	"encoding/json"
	"testing"

	"github.com/moeilijk/streamdeck-core/streamdeck"
)

// An inspector shows itself when the plugin has sent the last of what it
// opens with, and Stream Deck passes the messages on one after the other.
// The Reading inspector takes the sensors, the sources and the favorites
// from the catalog and never its readings: it is not sent them, and what it
// waits for stays small however many readings the source has. The dial
// inspector lists the readings for its pages and is sent them.
func TestAReadingInspectorOpensWithoutTheReadingsOfTheSource(t *testing.T) {
	d, rec := benchDeckTB(t) // 20 sensors of 16 readings
	if _, err := d.ShowTile(ReadingTile, "r", benchReading); err != nil {
		t.Fatal(err)
	}
	if _, err := d.ShowTile(DialTile, "d", `{"activeIndex":0,"pages":[]}`); err != nil {
		t.Fatal(err)
	}
	rec.Take()
	payload := json.RawMessage(`{"property_inspector":"propertyInspectorConnected"}`)
	p := d.Plugin()

	p.OnPropertyInspectorConnected(&streamdeck.EvSendToPlugin{Action: readingAction, Context: "r", Payload: &payload})
	sent, catalogs, ready := 0, 0, false
	for _, ev := range rec.Take() {
		if ev.Event != "sendToPropertyInspector" || ev.Context != "r" {
			continue
		}
		if ready {
			t.Fatalf("the Reading inspector is sent something after the word that it has everything")
		}
		sent += ev.Bytes
		ready = ev.Payload.InspectorReady
		if c := ev.Payload.Catalog; c != nil {
			catalogs++
			if len(c.Sensors) != 20 || len(c.Sources) == 0 {
				t.Fatalf("the catalog of the Reading inspector lists %d sensors and %d sources, want 20 sensors and its sources", len(c.Sensors), len(c.Sources))
			}
			if len(c.Readings) != 0 {
				t.Fatalf("the Reading inspector is sent %d readings in its catalog, want none: it does not read them", len(c.Readings))
			}
		}
	}
	if catalogs != 1 || !ready {
		t.Fatalf("the Reading inspector got %d catalogs and ready=%v, want one catalog and the word", catalogs, ready)
	}
	if most := 16 * 1024; sent > most {
		t.Fatalf("a Reading inspector opens with %d bytes, want at most %d", sent, most)
	}

	p.OnPropertyInspectorConnected(&streamdeck.EvSendToPlugin{Action: dialAction, Context: "d", Payload: &payload})
	readings := -1
	for _, ev := range rec.Take() {
		if c := ev.Payload.Catalog; c != nil && ev.Context == "d" {
			readings = len(c.Readings)
		}
	}
	if readings != 20*16 {
		t.Fatalf("the dial inspector is sent %d readings in its catalog, want the %d of its source", readings, 20*16)
	}
}

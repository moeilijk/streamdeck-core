package plugin

import (
	"fmt"
	"sync"
	"testing"
	"time"

	hwsensorsservice "github.com/moeilijk/streamdeck-core/service"
	"github.com/moeilijk/streamdeck-core/streamdeck/sdtest"
)

// askedHW counts how often the readings of each sensor are asked for, and
// gives every reading the number of the poll as its value.
type askedHW struct {
	mu       sync.Mutex
	pollTime uint64
	poll     int
	asked    map[string]int
}

func (h *askedHW) nextPoll() {
	h.mu.Lock()
	h.poll++
	// A poll of now, later than the last: the clock of Windows can give two
	// polls in a row the same time.
	h.pollTime = max(uint64(time.Now().UnixNano()), h.pollTime+1)
	h.mu.Unlock()
}

func (h *askedHW) PollTime() (uint64, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.pollTime, nil
}

func (h *askedHW) Sensors() ([]hwsensorsservice.Sensor, error) { return nil, nil }

func (h *askedHW) Sources() ([]hwsensorsservice.Source, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return []hwsensorsservice.Source{stubSource{id: hwsensorsservice.LocalSourceID, pollTime: h.pollTime, available: true}}, nil
}

func (h *askedHW) ReadingsForSensorID(uid string) ([]hwsensorsservice.Reading, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.asked == nil {
		h.asked = map[string]int{}
	}
	h.asked[uid]++
	out := make([]hwsensorsservice.Reading, 0, 8)
	for i := int32(1); i <= 8; i++ {
		out = append(out, valueReading{stubReading{id: i, typ: "Load", typeName: "Load", label: fmt.Sprintf("Core %d", i), unit: "%"}, float64(h.poll)})
	}
	return out, nil
}

func (h *askedHW) askedFor(uid string) int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.asked[uid]
}

// The tiles on one sensor, the cores of one processor for instance, read
// what the source polled once: the bridge is asked for the readings of a
// sensor once a poll, not once a tile. A new poll is asked for again, and
// every tile then has the value of that poll.
func TestReadingsOfASensorAreAskedOncePerPoll(t *testing.T) {
	rec := sdtest.NewRecorder(t)
	d, err := NewTestDeck(rec.SD(), time.Second, "")
	if err != nil {
		t.Fatal(err)
	}
	hw := &askedHW{}
	d.SetBackend(&testBackend{hw: hw})
	p := d.Plugin()

	const tiles = 8
	for i := 1; i <= tiles; i++ {
		stored := fmt.Sprintf(`{"sensorUid":"/cpu","readingId":"%d","isValid":true,"min":0,"max":100}`, i)
		if _, err := d.ShowTile(ReadingTile, fmt.Sprintf("core%d", i), stored); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := d.ShowTile(ReadingTile, "fan", `{"sensorUid":"/fans","readingId":"1","isValid":true,"min":0,"max":100}`); err != nil {
		t.Fatal(err)
	}
	renderAll := func() {
		d.InvalidateSources()
		for i := 1; i <= tiles; i++ {
			d.Render(fmt.Sprintf("core%d", i))
		}
		d.Render("fan")
	}

	for poll := 1; poll <= 3; poll++ {
		hw.nextPoll()
		renderAll()
		if got := hw.askedFor("/cpu"); got != poll {
			t.Fatalf("poll %d: the readings of /cpu were asked for %d times in all, want %d: once a poll for its %d tiles", poll, got, poll, tiles)
		}
		if got := hw.askedFor("/fans"); got != poll {
			t.Fatalf("poll %d: the readings of /fans were asked for %d times in all, want %d", poll, got, poll)
		}
		for _, uid := range []string{"/cpu", "/fans"} {
			readings, err := p.readings(uid)
			if err != nil {
				t.Fatal(err)
			}
			if v := readings[0].Value(); v != float64(poll) {
				t.Fatalf("poll %d: %s reads the value of poll %v", poll, uid, v)
			}
		}
	}

	// The same poll again asks nothing.
	renderAll()
	if got := hw.askedFor("/cpu"); got != 3 {
		t.Fatalf("a poll that stands still was asked for again: %d times in all, want 3", got)
	}
}

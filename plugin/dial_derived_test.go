package plugin

import (
	hwsensorsservice "github.com/moeilijk/streamdeck-core/service"
)

// valueReading is a reading with a value of its own.
type valueReading struct {
	stubReading
	value float64
}

func (r valueReading) Value() float64 { return r.value }

// valueHW gives every sensor the same three readings: 20 %, 60 % and
// 2048 KB/s. A test can stop its poll time.
type valueHW struct {
	pollTime uint64
}

func (h *valueHW) PollTime() (uint64, error)                   { return h.pollTime, nil }
func (h *valueHW) Sensors() ([]hwsensorsservice.Sensor, error) { return nil, nil }
func (h *valueHW) ReadingsForSensorID(string) ([]hwsensorsservice.Reading, error) {
	return []hwsensorsservice.Reading{
		valueReading{stubReading{id: 1, typ: "Load", label: "Core 1", unit: "%"}, 20},
		valueReading{stubReading{id: 2, typ: "Load", label: "Core 2", unit: "%"}, 60},
		valueReading{stubReading{id: 3, typ: "Throughput", label: "Download", unit: "KB/s"}, 2048},
		valueReading{stubReading{id: 4, typ: "Load", label: "Idle", unit: "%"}, 0},
	}, nil
}
func (h *valueHW) Sources() ([]hwsensorsservice.Source, error) {
	return []hwsensorsservice.Source{
		stubSource{id: hwsensorsservice.LocalSourceID, pollTime: h.pollTime, available: true},
	}, nil
}

func coreSlot(readingID int32) derivedSlotSettings {
	return derivedSlotSettings{SensorUID: localUID, ReadingID: readingID, IsValid: true}
}

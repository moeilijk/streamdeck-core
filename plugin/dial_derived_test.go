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

// valueHW gives every sensor the same readings: 20 %, 60 % and 2048 KB/s.
// Their type names are those of a bridge of its own: none is a type the
// plugins had before a bridge could name its types. A test can stop its poll time.
type valueHW struct {
	pollTime uint64
	// sensorsErr is what Sensors answers while the source is out.
	sensorsErr error
}

func (h *valueHW) PollTime() (uint64, error)                   { return h.pollTime, nil }
func (h *valueHW) Sensors() ([]hwsensorsservice.Sensor, error) { return nil, h.sensorsErr }
func (h *valueHW) ReadingsForSensorID(string) ([]hwsensorsservice.Reading, error) {
	return []hwsensorsservice.Reading{
		valueReading{stubReading{id: 1, typ: "Load", typeName: "Humidity", label: "Core 1", unit: "%"}, 20},
		valueReading{stubReading{id: 2, typ: "Load", typeName: "Humidity", label: "Core 2", unit: "%"}, 60},
		valueReading{stubReading{id: 3, typ: "Throughput", typeName: "Flow", label: "Download", unit: "KB/s"}, 2048},
		valueReading{stubReading{id: 4, typ: "Load", typeName: "Humidity", label: "Idle", unit: "%"}, 0},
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

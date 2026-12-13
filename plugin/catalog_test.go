package plugin

import (
	"testing"

	hwsensorsservice "github.com/moeilijk/streamdeck-core/service"
)

// The names are those of sensors on a real machine (LibreHardwareMonitor and
// HWiNFO, 04-12-2026). A sensor source that says nothing leaves it to the name.
func TestCategoryByName(t *testing.T) {
	tests := []struct {
		sensor string
		want   string
	}{
		{"AMD Ryzen 7 9800X3D", hwsensorsservice.CategoryCPU},
		{"Intel Core i7-13700K", hwsensorsservice.CategoryCPU},
		{"CPU [#0]: AMD Ryzen 7 9800X3D", hwsensorsservice.CategoryCPU},
		{"NVIDIA GeForce RTX 4070 Ti SUPER", hwsensorsservice.CategoryGPU},
		{"AMD Radeon(TM) Graphics", hwsensorsservice.CategoryGPU},
		{"Intel Arc A770", hwsensorsservice.CategoryGPU},
		{"Total Memory", hwsensorsservice.CategoryMemory},
		{"Virtual Memory", hwsensorsservice.CategoryMemory},
		{"Samsung SSD 9100 PRO 1TB", hwsensorsservice.CategoryDisk},
		{"S.M.A.R.T.: TOSHIBA HDWD130", hwsensorsservice.CategoryDisk},
		{"Drive: WDC WD30EFRX-68EUZN0", hwsensorsservice.CategoryDisk},
		{"Ethernet 5", hwsensorsservice.CategoryNetwork},
		{"WiFi 2", hwsensorsservice.CategoryNetwork},
		{"Bluetooth Network Connection", hwsensorsservice.CategoryNetwork},
		{"Intel Wi-Fi 7 BE200", hwsensorsservice.CategoryNetwork},
		{"Nuvoton NCT6798D", hwsensorsservice.CategoryMotherboard},
		{"ITE IT8696E", hwsensorsservice.CategoryMotherboard},
		{"Battery", hwsensorsservice.CategoryOther},
		// A word inside another word names nothing: a motherboard that
		// mentions WiFi is not a network adapter, "Balance" is not a LAN,
		// "Program" is not RAM, "Search" is not an Arc GPU.
		{"Gigabyte X870E AORUS ELITE WIFI7", hwsensorsservice.CategoryOther},
		{"System: GIGABYTE X870E AORUS ELITE WIFI7", hwsensorsservice.CategoryOther},
		{"Balance", hwsensorsservice.CategoryOther},
		{"Program", hwsensorsservice.CategoryOther},
		{"Search", hwsensorsservice.CategoryOther},
		{"Satellite", hwsensorsservice.CategoryOther},
		// A disk whose name says nothing about disks.
		{"TOSHIBA HDWD130", hwsensorsservice.CategoryOther},
		{"WDC WD30EFRX-68EUZN0", hwsensorsservice.CategoryOther},
	}

	for _, tc := range tests {
		if got := CategoryByName(tc.sensor); got != tc.want {
			t.Errorf("%q: expected %q, got %q", tc.sensor, tc.want, got)
		}
	}
}

// The sensor source knows its hardware: what it says goes before the name.
func TestSensorCategoryComesFromTheSource(t *testing.T) {
	tests := []struct {
		name   string
		sensor catalogSensor
		want   string
	}{
		{"the source says motherboard, the name says nothing", catalogSensor{"/motherboard", "Gigabyte X870E AORUS ELITE WIFI7", hwsensorsservice.CategoryMotherboard}, hwsensorsservice.CategoryMotherboard},
		{"the source says disk, the name says nothing", catalogSensor{"/hdd/0", "TOSHIBA HDWD130", hwsensorsservice.CategoryDisk}, hwsensorsservice.CategoryDisk},
		{"the source says other, the name says network", catalogSensor{"402", "Network Monitor Tool", hwsensorsservice.CategoryOther}, hwsensorsservice.CategoryOther},
		{"an answer that is no category leaves it to the name", catalogSensor{"/nic/0", "Ethernet", "no such category"}, hwsensorsservice.CategoryNetwork},
		{"no answer leaves it to the name", catalogSensor{"/gpu-nvidia/0", "NVIDIA GeForce RTX 4070 Ti SUPER", ""}, hwsensorsservice.CategoryGPU},
		{"no answer and a name that says nothing", catalogSensor{"/battery/0", "Battery", ""}, hwsensorsservice.CategoryOther},
	}
	for _, tc := range tests {
		if got := sensorCategory(tc.sensor); got != tc.want {
			t.Errorf("%s: expected %q, got %q", tc.name, tc.want, got)
		}
	}

	board := catalogSensor{"/motherboard", "Gigabyte X870E AORUS ELITE WIFI7", hwsensorsservice.CategoryMotherboard}
	if got := sensorPayload(board).Category; got != hwsensorsservice.CategoryMotherboard {
		t.Errorf("sensor payload: expected %q, got %q", hwsensorsservice.CategoryMotherboard, got)
	}
	settings := &actionSettings{SensorUID: "/motherboard", ReadingID: 7}
	if got := favoriteFromSelection(findSensor([]hwsensorsservice.Sensor{board}, "/motherboard"), settings, stubReading{}).Category; got != hwsensorsservice.CategoryMotherboard {
		t.Errorf("new favorite: expected %q, got %q", hwsensorsservice.CategoryMotherboard, got)
	}
	// A sensor the source does not list has its id for a name.
	if got := favoriteFromSelection(findSensor(nil, "/motherboard"), settings, stubReading{}); got.SensorName != "/motherboard" || got.Category != hwsensorsservice.CategoryMotherboard {
		t.Errorf("favorite of an unlisted sensor: got name %q, category %q", got.SensorName, got.Category)
	}
}

// A favorite saved by a version that went by the name alone has the category
// of that version. It shows the category its sensor has now.
func TestFavoritesTakeTheCategoryOfTheirSensor(t *testing.T) {
	sensors := []hwsensorsservice.Sensor{
		catalogSensor{"/motherboard", "Gigabyte X870E AORUS ELITE WIFI7", hwsensorsservice.CategoryMotherboard},
		catalogSensor{"/hdd/0", "TOSHIBA HDWD130", hwsensorsservice.CategoryDisk},
	}
	stored := []favoriteReading{
		{ID: "/motherboard|1", SensorUID: "/motherboard", SensorName: "Gigabyte X870E AORUS ELITE WIFI7", Category: hwsensorsservice.CategoryNetwork},
		{ID: "/hdd/0|2", SensorUID: "/hdd/0", SensorName: "TOSHIBA HDWD130", Category: hwsensorsservice.CategoryOther},
		{ID: "/gone|3", SensorUID: "/gone", SensorName: "A sensor that is gone", Category: hwsensorsservice.CategoryCPU},
	}
	got := map[string]string{}
	for _, favorite := range favoritesWithCategories(stored, sensors) {
		got[favorite.SensorUID] = favorite.Category
	}
	want := map[string]string{"/motherboard": hwsensorsservice.CategoryMotherboard, "/hdd/0": hwsensorsservice.CategoryDisk, "/gone": hwsensorsservice.CategoryCPU}
	for uid, category := range want {
		if got[uid] != category {
			t.Errorf("%s: expected %q, got %q", uid, category, got[uid])
		}
	}
}

func TestReadingPayloadIncludesSearchMetadata(t *testing.T) {
	reading := stubReading{
		id:    42,
		typ:   "Load",
		label: "CPU Total",
		unit:  "%",
	}

	payload := readingPayload(catalogSensor{id: "/amdcpu/0", name: "AMD Ryzen 7 9800X3D"}, reading)
	if payload.Category != "cpu" {
		t.Fatalf("expected cpu category, got %q", payload.Category)
	}
	if payload.SensorUID != "/amdcpu/0" {
		t.Fatalf("expected sensor UID to be copied")
	}
	if payload.SearchText == "" {
		t.Fatalf("expected search text to be populated")
	}
}

func TestFavoriteID(t *testing.T) {
	got := FavoriteID("/amdcpu/0", 42)
	want := "/amdcpu/0|42"
	if got != want {
		t.Fatalf("expected %q, got %q", want, got)
	}
}

type stubReading struct {
	id  int32
	typ string
	// typeName is the reading type a Global Threshold compares with.
	typeName string
	label    string
	unit     string
}

func (r stubReading) ID() int32                { return r.id }
func (r stubReading) TypeName() string         { return r.typeName }
func (r stubReading) Type() string             { return r.typ }
func (r stubReading) Label() string            { return r.label }
func (r stubReading) Unit() string             { return r.unit }
func (r stubReading) Value() float64           { return 0 }
func (r stubReading) ValueNormalized() float64 { return 0 }
func (r stubReading) ValueMin() float64        { return 0 }
func (r stubReading) ValueMax() float64        { return 0 }
func (r stubReading) ValueAvg() float64        { return 0 }

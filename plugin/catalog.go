package plugin

import (
	"fmt"
	"log"
	"sort"
	"strings"
	"sync"
	"unicode"

	hwsensorsservice "github.com/moeilijk/streamdeck-core/service"
	"github.com/moeilijk/streamdeck-core/streamdeck"
)

// sensorCategory is the category of a sensor. The sensor source knows its
// hardware and its answer comes first. When it has none, the category comes
// from the name of the sensor.
func sensorCategory(sensor hwsensorsservice.Sensor) string {
	if category := sensor.Category(); hwsensorsservice.IsCategory(category) {
		return category
	}
	return CategoryByName(sensor.Name())
}

// categoryWords are the words that name a category, in the order they are
// tried. A name is matched by whole words: "WiFi 2" is a network adapter,
// "X870E AORUS ELITE WIFI7" is a motherboard that only mentions it.
var categoryWords = []struct {
	category string
	words    []string
	phrases  []string
}{
	{hwsensorsservice.CategoryCPU, []string{"cpu", "ryzen", "threadripper", "xeon", "epyc", "athlon", "celeron", "pentium"}, []string{"core i3", "core i5", "core i7", "core i9", "core ultra"}},
	{hwsensorsservice.CategoryGPU, []string{"gpu", "nvidia", "geforce", "radeon", "rtx", "gtx", "arc"}, nil},
	{hwsensorsservice.CategoryMemory, []string{"memory", "ram", "dimm"}, nil},
	{hwsensorsservice.CategoryDisk, []string{"disk", "drive", "ssd", "hdd", "nvme", "smart"}, []string{"s.m.a.r.t"}},
	{hwsensorsservice.CategoryNetwork, []string{"network", "ethernet", "wireless", "wifi", "wlan", "lan", "nic"}, []string{"wi-fi"}},
	{hwsensorsservice.CategoryMotherboard, []string{"motherboard", "mainboard", "chipset", "superio", "nuvoton", "ite"}, nil},
}

// CategoryByName is the category the name of a sensor points at, or
// CategoryOther. A sensor source that says nothing about the kind of a sensor
// can use it for the names it does not know itself.
func CategoryByName(sensorName string) string {
	name := strings.ToLower(sensorName)
	words := map[string]bool{}
	for _, word := range strings.FieldsFunc(name, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r)
	}) {
		words[word] = true
	}
	for _, entry := range categoryWords {
		for _, phrase := range entry.phrases {
			if strings.Contains(name, phrase) {
				return entry.category
			}
		}
		for _, word := range entry.words {
			if words[word] {
				return entry.category
			}
		}
	}
	return hwsensorsservice.CategoryOther
}

func searchText(parts ...string) string {
	filtered := make([]string, 0, len(parts))
	for _, part := range parts {
		part = strings.TrimSpace(strings.ToLower(part))
		if part != "" {
			filtered = append(filtered, part)
		}
	}
	return strings.Join(filtered, " ")
}

func sensorPayload(sensor hwsensorsservice.Sensor) *evSendSensorsPayloadSensor {
	sensorID, sensorName := sensor.ID(), sensor.Name()
	category := sensorCategory(sensor)
	source, _ := hwsensorsservice.SplitSensorUID(sensorID)
	return &evSendSensorsPayloadSensor{
		UID:        sensorID,
		Name:       sensorName,
		Category:   category,
		SearchText: searchText(sensorName, category, sensorID, hwsensorsservice.SourceDisplayName(source)),
		Source:     source,
	}
}

func readingPayload(sensor hwsensorsservice.Sensor, reading hwsensorsservice.Reading) *evSendReadingsPayloadReading {
	sensorID, sensorName := sensor.ID(), sensor.Name()
	category := sensorCategory(sensor)
	source, _ := hwsensorsservice.SplitSensorUID(sensorID)
	return &evSendReadingsPayloadReading{
		ID:         reading.ID(),
		Label:      reading.Label(),
		Prefix:     reading.Unit(),
		Unit:       reading.Unit(),
		Type:       reading.Type(),
		TypeName:   reading.TypeName(),
		SensorUID:  sensorID,
		SensorName: sensorName,
		Category:   category,
		SearchText: searchText(sensorName, category, reading.Type(), reading.Label(), reading.Unit(), hwsensorsservice.SourceDisplayName(source)),
		Source:     source,
	}
}

func (p *Plugin) favoriteReadingsSnapshot() []favoriteReading {
	p.mu.RLock()
	defer p.mu.RUnlock()

	if len(p.globalSettings.FavoriteReadings) == 0 {
		return nil
	}

	out := make([]favoriteReading, len(p.globalSettings.FavoriteReadings))
	copy(out, p.globalSettings.FavoriteReadings)
	return out
}

// sendCatalogToPropertyInspector sends the catalog with the readings of the
// source of the tile's sensor.
func (p *Plugin) sendCatalogToPropertyInspector(action, context string, settings *actionSettings, sensors []hwsensorsservice.Sensor) error {
	source, _ := hwsensorsservice.SplitSensorUID(settings.SensorUID)
	return p.sendCatalogForSource(action, context, settings, sensors, source)
}

// sendCatalogForSource sends the sensors of all sources, so the inspector
// can list them per source, and the readings of one source only: with many
// sources the readings of all of them make every inspector slow to open.
// The inspector asks for another source's readings when its Source filter
// changes (requestCatalogSource).
func (p *Plugin) sendCatalogForSource(action, context string, settings *actionSettings, sensors []hwsensorsservice.Sensor, source string) error {
	catalog := p.buildCatalog(sensors, source, catalogHasReadings(action))
	return p.sd.SendToPropertyInspector(action, context, evSendCatalogPayload{Catalog: catalog, Settings: settings})
}

// catalogReadingsAtOnce is how many sensors are asked for their readings
// at the same time when a catalog is built.
const catalogReadingsAtOnce = 8

// catalogHasReadings says whether the inspector of action reads the readings
// of the catalog. The dial inspector lists them for its pages. The Reading
// inspector takes its sources and its favorites from the catalog and gets
// the readings of its sensor in a message of their own: the readings of a
// whole source (92 KB for 323 readings) were sent to it at every opening,
// and it waited for them before it showed itself.
func catalogHasReadings(action string) bool { return action == dialAction }

// buildCatalog lists every sensor and, withReadings, the readings of the
// sensors of source.
func (p *Plugin) buildCatalog(sensors []hwsensorsservice.Sensor, source string, withReadings bool) *evSendCatalogPayloadCatalog {
	catalog := &evSendCatalogPayloadCatalog{
		Source:    source,
		Sensors:   make([]*evSendSensorsPayloadSensor, 0, len(sensors)),
		Readings:  make([]*evSendReadingsPayloadReading, 0),
		Favorites: favoritesWithCategories(p.favoriteReadingsSnapshot(), sensors),
	}

	catalog.Sources = p.sourcesPayload()

	var ofSource []hwsensorsservice.Sensor
	for _, sensor := range sensors {
		sensorID := sensor.ID()
		catalog.Sensors = append(catalog.Sensors, sensorPayload(sensor))
		if sensorSource, _ := hwsensorsservice.SplitSensorUID(sensorID); withReadings && sensorSource == source {
			ofSource = append(ofSource, sensor)
		}
	}

	// The readings of the sensors are asked side by side: one after the
	// other, the calls of twenty sensors were most of the time an inspector
	// waited for the plugin.
	perSensor := make([][]hwsensorsservice.Reading, len(ofSource))
	var wg sync.WaitGroup
	asking := make(chan struct{}, catalogReadingsAtOnce)
	for i, sensor := range ofSource {
		wg.Add(1)
		asking <- struct{}{}
		go func(i int, sensorID string) {
			defer wg.Done()
			defer func() { <-asking }()
			readings, err := p.readings(sensorID)
			if err != nil {
				log.Printf("sendCatalogToPropertyInspector ReadingsForSensorID sensor=%s: %v\n", sensorID, err)
				return
			}
			perSensor[i] = readings
		}(i, sensor.ID())
	}
	wg.Wait()

	for i, sensor := range ofSource {
		for _, reading := range perSensor[i] {
			catalog.Readings = append(catalog.Readings, readingPayload(sensor, reading))
		}
	}

	return catalog
}

func FavoriteID(sensorUID string, readingID int32) string {
	return fmt.Sprintf("%s|%d", sensorUID, readingID)
}

// unlistedSensor stands in for a sensor its source does not list: it has its
// id for a name and no category.
type unlistedSensor string

func (s unlistedSensor) ID() string   { return string(s) }
func (s unlistedSensor) Name() string { return string(s) }
func (s unlistedSensor) SourceID() string {
	source, _ := hwsensorsservice.SplitSensorUID(string(s))
	return source
}
func (unlistedSensor) Category() string { return "" }

func findSensor(sensors []hwsensorsservice.Sensor, sensorID string) hwsensorsservice.Sensor {
	for _, sensor := range sensors {
		if sensor.ID() == sensorID {
			return sensor
		}
	}
	return unlistedSensor(sensorID)
}

func favoriteFromSelection(sensor hwsensorsservice.Sensor, settings *actionSettings, reading hwsensorsservice.Reading) favoriteReading {
	return favoriteReading{
		ID:           FavoriteID(settings.SensorUID, settings.ReadingID),
		SensorUID:    settings.SensorUID,
		SensorName:   sensor.Name(),
		ReadingID:    settings.ReadingID,
		ReadingLabel: reading.Label(),
		ReadingUnit:  reading.Unit(),
		Category:     sensorCategory(sensor),
	}
}

// favoritesWithCategories gives every favorite the category its sensor has
// now. A favorite stores the category it was saved with, and that one can be
// from a version that went by the name of the sensor alone. A favorite whose
// sensor is not listed keeps what it has.
func favoritesWithCategories(favorites []favoriteReading, sensors []hwsensorsservice.Sensor) []favoriteReading {
	if len(favorites) == 0 {
		return favorites
	}
	categories := make(map[string]string, len(sensors))
	for _, sensor := range sensors {
		categories[sensor.ID()] = sensorCategory(sensor)
	}
	for i := range favorites {
		if category, ok := categories[favorites[i].SensorUID]; ok {
			favorites[i].Category = category
		}
	}
	sortFavorites(favorites)
	return favorites
}

func findFavoriteByID(favorites []favoriteReading, id string) (favoriteReading, int, bool) {
	for i, favorite := range favorites {
		if favorite.ID == id {
			return favorite, i, true
		}
	}
	return favoriteReading{}, -1, false
}

func sortFavorites(favorites []favoriteReading) {
	sort.SliceStable(favorites, func(i, j int) bool {
		left := favorites[i]
		right := favorites[j]

		if left.Category != right.Category {
			return left.Category < right.Category
		}
		if left.SensorName != right.SensorName {
			return left.SensorName < right.SensorName
		}
		if left.ReadingLabel != right.ReadingLabel {
			return left.ReadingLabel < right.ReadingLabel
		}
		return left.ID < right.ID
	})
}

func (p *Plugin) persistGlobalSettings() error {
	p.mu.RLock()
	gs := p.globalSettings
	p.mu.RUnlock()
	return p.sd.SetGlobalSettings(gs)
}

// toggleFavorite saves the reading of a selection as a favorite, or removes it
// when it is one already. It gives the sensors it read, for the answer to the
// inspector.
func (p *Plugin) toggleFavorite(settings *actionSettings) ([]hwsensorsservice.Sensor, error) {
	if settings == nil || settings.SensorUID == "" || settings.ReadingID == 0 || !settings.IsValid {
		return nil, fmt.Errorf("favorite requires a valid sensor and reading selection")
	}

	sensors, err := p.sensors()
	if err != nil {
		return nil, err
	}

	reading, _, err := p.getReading(settings.SensorUID, settings.ReadingID)
	if err != nil {
		return nil, err
	}

	favorite := favoriteFromSelection(findSensor(sensors, settings.SensorUID), settings, reading)

	p.mu.Lock()
	_, index, exists := findFavoriteByID(p.globalSettings.FavoriteReadings, favorite.ID)
	if exists {
		p.globalSettings.FavoriteReadings = append(
			p.globalSettings.FavoriteReadings[:index],
			p.globalSettings.FavoriteReadings[index+1:]...,
		)
	} else {
		p.globalSettings.FavoriteReadings = append(p.globalSettings.FavoriteReadings, favorite)
		sortFavorites(p.globalSettings.FavoriteReadings)
	}
	p.mu.Unlock()

	return sensors, p.persistGlobalSettings()
}

// dropFavorite removes a favorite by its id. It reports whether there was one.
func (p *Plugin) dropFavorite(favoriteID string) (bool, error) {
	if favoriteID == "" {
		return false, fmt.Errorf("favorite id is required")
	}

	p.mu.Lock()
	_, index, exists := findFavoriteByID(p.globalSettings.FavoriteReadings, favoriteID)
	if !exists {
		p.mu.Unlock()
		return false, nil
	}
	p.globalSettings.FavoriteReadings = append(
		p.globalSettings.FavoriteReadings[:index],
		p.globalSettings.FavoriteReadings[index+1:]...,
	)
	p.mu.Unlock()

	return true, p.persistGlobalSettings()
}

func (p *Plugin) toggleFavoriteSelection(action, context string, settings *actionSettings) error {
	sensors, err := p.toggleFavorite(settings)
	if err != nil {
		return err
	}
	return p.sendCatalogToPropertyInspector(action, context, settings, sensors)
}

func (p *Plugin) removeFavorite(action, context string, settings *actionSettings, favoriteID string) error {
	removed, err := p.dropFavorite(favoriteID)
	if err != nil || !removed {
		return err
	}

	sensors, err := p.sensors()
	if err != nil {
		return err
	}

	return p.sendCatalogToPropertyInspector(action, context, settings, sensors)
}

// favoritesForInspector is the list of favorites as an inspector shows it:
// each with the category its sensor has now.
func (p *Plugin) favoritesForInspector() []favoriteReading {
	favorites := p.favoriteReadingsSnapshot()
	sensors, err := p.sensors()
	if err != nil {
		return favorites
	}
	return favoritesWithCategories(favorites, sensors)
}

// slotSelection is the reading one slot of a tile with several readings has
// chosen, as the selection of a Reading tile.
func (p *Plugin) slotSelection(action, context string, slot int) (actionSettings, bool) {
	p.mu.RLock()
	defer p.mu.RUnlock()
	switch action {
	case derivedAction:
		ds, ok := p.derivedSettings[context]
		if !ok || slot < 0 || slot >= len(ds.Slots) {
			return actionSettings{}, false
		}
		s := ds.Slots[slot]
		return actionSettings{SensorUID: s.SensorUID, ReadingID: s.ReadingID, ReadingLabel: s.ReadingLabel, IsValid: s.IsValid}, true
	case compositeAction:
		cs, ok := p.compositeSettings[context]
		if !ok || slot < 0 || slot >= len(cs.Slots) {
			return actionSettings{}, false
		}
		s := cs.Slots[slot]
		return actionSettings{SensorUID: s.SensorUID, ReadingID: s.ReadingID, ReadingLabel: s.ReadingLabel, IsValid: s.IsValid}, true
	}
	return actionSettings{}, false
}

// handleSlotFavorite does Save Current and Delete of the Favorites section of
// one slot, and tells the inspector the list as it is afterwards. It reports
// whether field was one of the two.
func (p *Plugin) handleSlotFavorite(event *streamdeck.EvSendToPlugin, sdpi *evSdpiCollection, slot int, field string) bool {
	switch field {
	case "toggleFavoriteCurrent":
		selection, ok := p.slotSelection(event.Action, event.Context, slot)
		if !ok {
			return true
		}
		if _, err := p.toggleFavorite(&selection); err != nil {
			log.Println("slot toggleFavoriteCurrent", err)
			return true
		}
	case "removeFavorite":
		if _, err := p.dropFavorite(sdpi.Value); err != nil {
			log.Println("slot removeFavorite", err)
			return true
		}
	default:
		return false
	}
	payload := map[string]interface{}{"favorites": p.favoritesForInspector()}
	if err := p.sd.SendToPropertyInspector(event.Action, event.Context, payload); err != nil {
		log.Printf("slot favorites SendToPropertyInspector: %v", err)
	}
	return true
}

// sendCatalogOfSource answers the inspector's request for the readings of
// one source.
func (p *Plugin) sendCatalogOfSource(action, context, source string) {
	sensors, err := p.sensors()
	if err != nil {
		log.Printf("requestCatalogSource sensors: %v", err)
		return
	}
	settings := actionSettings{}
	if action != dialAction {
		if s, err := p.am.getSettings(context); err == nil {
			settings = s
		}
	}
	if err := p.sendCatalogForSource(action, context, &settings, sensors, source); err != nil {
		log.Printf("requestCatalogSource: %v", err)
	}
}

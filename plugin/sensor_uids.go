package plugin

import "log"

// The sensor UIDs of everything on the deck. A product that moves tiles from
// one source to another, or needs to know which sources are in use, goes
// through these two functions and never walks the settings itself.

// sensorUIDsInUse lists the sensor UID of every reading a tile on the deck
// shows: reading tiles and the slots of composite and derived tiles, on a
// key or as a page of a dial.
func (p *Plugin) SensorUIDsInUse() []string {
	var uids []string
	add := func(uid string) {
		if uid != "" {
			uids = append(uids, uid)
		}
	}
	if p.am != nil {
		for _, a := range p.am.AllActions() {
			if a.settings != nil {
				add(a.settings.SensorUID)
			}
		}
	}
	p.mu.RLock()
	defer p.mu.RUnlock()
	for _, cs := range p.compositeSettings {
		for i := 0; i < cs.SlotCount && i < len(cs.Slots); i++ {
			add(cs.Slots[i].SensorUID)
		}
	}
	for _, ds := range p.derivedSettings {
		for i := 0; i < ds.SlotCount && i < len(ds.Slots); i++ {
			add(ds.Slots[i].SensorUID)
		}
	}
	// The pages of a dial are tiles, and are among the tiles above.
	return uids
}

// rewriteSensorUIDs gives every sensor UID on the deck and in the favorites
// to rewrite, takes over the UIDs it changes, and stores the tiles and the
// favorites that changed. rewrite returns the new UID and true, or false to
// leave a UID as it is.
//
// A favorite's id is built from its UID, so it follows; a favorite that then
// exists twice is kept once.
func (p *Plugin) RewriteSensorUIDs(rewrite func(uid string) (string, bool)) {
	type stored struct {
		ctx      string
		settings any
	}
	var changed []stored

	if p.am != nil {
		for _, a := range p.am.AllActions() {
			if a.settings == nil {
				continue
			}
			uid, ok := rewrite(a.settings.SensorUID)
			if !ok {
				continue
			}
			settings := *a.settings
			settings.SensorUID = uid
			p.am.SetAction(a.action, a.context, &settings)
			changed = append(changed, stored{a.context, &settings})
		}
	}

	p.mu.Lock()
	for ctx, cs := range p.compositeSettings {
		tileChanged := false
		for i := range cs.Slots {
			if uid, ok := rewrite(cs.Slots[i].SensorUID); ok {
				cs.Slots[i].SensorUID = uid
				tileChanged = true
			}
		}
		if tileChanged {
			changed = append(changed, stored{ctx, cs})
		}
	}
	for ctx, ds := range p.derivedSettings {
		tileChanged := false
		for i := range ds.Slots {
			if uid, ok := rewrite(ds.Slots[i].SensorUID); ok {
				ds.Slots[i].SensorUID = uid
				tileChanged = true
			}
		}
		if tileChanged {
			changed = append(changed, stored{ctx, ds})
		}
	}
	// The pages of a dial are tiles: they are among the tiles above, and what
	// they store reaches the settings of their dial.
	favoritesChanged := p.rewriteFavoriteUIDs(rewrite)
	persist := p.globalSettings
	p.mu.Unlock()

	if p.sd == nil {
		return
	}
	for _, c := range changed {
		if err := p.sd.SetSettings(c.ctx, c.settings); err != nil {
			log.Printf("rewriteSensorUIDs SetSettings: %v\n", err)
		}
	}
	if favoritesChanged {
		if err := p.sd.SetGlobalSettings(persist); err != nil {
			log.Printf("rewriteSensorUIDs SetGlobalSettings: %v\n", err)
		}
	}
}

// rewriteFavoriteUIDs does the same for the favorites. Caller holds p.mu.
func (p *Plugin) rewriteFavoriteUIDs(rewrite func(uid string) (string, bool)) bool {
	changed := false
	favs := p.globalSettings.FavoriteReadings
	out := make([]favoriteReading, 0, len(favs))
	seen := map[string]bool{}
	for _, fav := range favs {
		if uid, ok := rewrite(fav.SensorUID); ok {
			fav.SensorUID = uid
			fav.ID = FavoriteID(uid, fav.ReadingID)
			changed = true
		}
		if seen[fav.ID] {
			changed = true
			continue
		}
		seen[fav.ID] = true
		out = append(out, fav)
	}
	if changed {
		sortFavorites(out)
		p.globalSettings.FavoriteReadings = out
	}
	return changed
}

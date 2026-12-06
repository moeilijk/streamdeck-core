package plugin

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"log"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/moeilijk/streamdeck-core/graph"
	"golang.org/x/image/font"
	"golang.org/x/image/math/fixed"
)

// clockColonStep is the distance between two opacities of the colon. Sixteen
// levels keep the fade even to the eye and hold a clock to about four images
// a second, where every 50 ms tick would send twenty.
const clockColonStep = 17

// An eight-second cosine cycle has no abrupt changes at either end of the fade.
func clockColonOpacity(now time.Time) uint8 {
	phase := float64(now.UnixMilli()%8000) / 8000
	level := math.Round(255 * (0.5 + 0.5*math.Cos(2*math.Pi*phase)) / clockColonStep)
	return uint8(level * clockColonStep)
}

// renderClock draws the clock on a surface. The layout is that of a key,
// scaled to the height of the surface.
func renderClock(now time.Time, settings clockSettings, sf surface) ([]byte, error) {
	sf = sf.orKey()
	img := image.NewRGBA(image.Rect(0, 0, sf.width, sf.height))
	bg := colorOr(settings.BackgroundColor, color.RGBA{0, 0, 0, 255})
	draw.Draw(img, img.Bounds(), image.NewUniform(bg), image.Point{}, draw.Src)
	textColor := colorOr(settings.ValueTextColor, color.RGBA{255, 255, 255, 255})
	dateColor := colorOr(settings.TitleColor, color.RGBA{190, 190, 200, 255})
	// The outline and the backdrop have the colour of the outline, else of
	// the background, as on a tile that shows a value.
	outline := bg
	if settings.TextStrokeColor != "" {
		outline = hexToRGBA(settings.TextStrokeColor)
	}
	var stroke, backdrop *color.RGBA
	if settings.TextStroke {
		stroke = outline
	}
	if settings.TextShadow {
		backdrop = outline
	}
	fm := graph.FontManagerFor(settings.CondensedFont)
	weekday, date := clockCalendar(now, settings)
	drawCenteredTextWith(img, fm, weekday, sf.scaleInt(18), clockFitSize(weekday, sf.scale(12), sf), textColor, stroke, backdrop)
	face, err := fm.GetFaceOfSize(sf.scale(20))
	if err != nil {
		return nil, err
	}
	text, suffix := clockTimeText(now, settings)
	date += suffix
	point := fixed.Point26_6{X: (fixed.I(sf.width) - font.MeasureString(face, text)) / 2, Y: fixed.I(sf.scaleInt(44))}
	if backdrop != nil {
		graph.DrawTextShadow(img, face, text, point, backdrop)
	}
	if stroke != nil {
		d := &font.Drawer{Dst: img, Face: face, Src: image.NewUniform(stroke)}
		for dy := -1; dy <= 1; dy++ {
			for dx := -1; dx <= 1; dx++ {
				if dx != 0 || dy != 0 {
					d.Dot = fixed.Point26_6{X: point.X + fixed.I(dx), Y: point.Y + fixed.I(dy)}
					d.DrawString(text)
				}
			}
		}
	}
	d := &font.Drawer{Dst: img, Face: face, Dot: point}
	for _, ch := range text {
		d.Src = image.NewUniform(textColor)
		if ch == ':' && !settings.StaticColon {
			// The colon fades between the text colour and nothing.
			a := uint32(clockColonOpacity(now))
			d.Src = image.NewUniform(color.RGBA{
				uint8(uint32(textColor.R) * a / 255), uint8(uint32(textColor.G) * a / 255),
				uint8(uint32(textColor.B) * a / 255), uint8(a),
			})
		}
		d.DrawString(string(ch))
	}
	drawCenteredTextWith(img, fm, date, sf.scaleInt(63), clockFitSize(date, sf.scale(9), sf), dateColor, stroke, backdrop)
	var buf bytes.Buffer
	err = png.Encode(&buf, img)
	return buf.Bytes(), err
}

// clockTimeText is the time as the clock shows it, and what goes behind the
// date with it: AM or PM on a twelve-hour clock.
func clockTimeText(now time.Time, settings clockSettings) (text, dateSuffix string) {
	if settings.TwelveHour {
		return now.Format("03:04"), " " + now.Format("PM")
	}
	return now.Format("15:04"), ""
}

// The clock runs independently of sensor polling, also while the source is offline.
func (p *Plugin) runClocks(done <-chan struct{}) {
	ticker := time.NewTicker(50 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-done:
			return
		case now := <-ticker.C:
			p.updateClocks(now)
		}
	}
}

// clockSettings is what the clock's inspector stores on the key. The inspector
// supplies the names of the weekdays (Sunday first) and the months in the
// chosen language. A key without them shows English.
type clockSettings struct {
	Language    string     `json:"language"`
	Weekdays    [7]string  `json:"weekdays"`
	Months      [12]string `json:"months"`
	TwelveHour  bool       `json:"twelveHour"`
	StaticColon bool       `json:"staticColon"`

	// The text options of the tiles that show a value, under the same keys.
	// Empty is the clock as it was: white on black, the date in grey.
	BackgroundColor string `json:"backgroundColor,omitempty"`
	ValueTextColor  string `json:"valueTextColor,omitempty"` // the day and the time
	TitleColor      string `json:"titleColor,omitempty"`     // the date
	CondensedFont   bool   `json:"condensedFont,omitempty"`
	TextShadow      bool   `json:"textShadow,omitempty"`
	TextStroke      bool   `json:"textStroke,omitempty"`
	TextStrokeColor string `json:"textStrokeColor,omitempty"`
}

type clockState struct {
	settings  clockSettings
	lastFrame string
}

// clockCalendar gives the weekday and the date as the key shows them.
func clockCalendar(now time.Time, settings clockSettings) (string, string) {
	weekday := settings.Weekdays[now.Weekday()]
	if weekday == "" {
		weekday = now.Format("Mon")
	}
	month := settings.Months[int(now.Month())-1]
	if month == "" {
		month = now.Format("Jan")
	}
	return strings.ToUpper(weekday), now.Format("02") + " " + strings.ToUpper(month)
}

// clockFitSize is the font size at which txt fits the surface: size, or
// smaller for a long name such as the Latvian "SVĒTD".
func clockFitSize(txt string, size float64, sf surface) float64 {
	const margin = 4
	for ; size > 6; size -= 0.5 {
		face, err := graph.GetSharedFontFaceManager().GetFaceOfSize(size)
		if err != nil || font.MeasureString(face, txt).Ceil() <= sf.width-2*margin {
			break
		}
	}
	return size
}

func (p *Plugin) setClockSettings(context string, raw *json.RawMessage) {
	var settings clockSettings
	if raw != nil {
		if err := json.Unmarshal(*raw, &settings); err != nil {
			log.Printf("Clock settings: %v", err)
			return
		}
	}
	p.mu.Lock()
	if p.clockContexts == nil {
		p.clockContexts = make(map[string]*clockState)
	}
	p.clockContexts[context] = &clockState{settings: settings}
	p.mu.Unlock()
}

func (p *Plugin) updateClocks(now time.Time) {
	type update struct {
		context  string
		state    *clockState
		settings clockSettings
		key      string
	}
	var updates []update
	p.mu.RLock()
	for context, state := range p.clockContexts {
		// A new image when the minute turns or the colon reaches its next level.
		key := now.Format("2006-01-02T15:04-0700")
		if !state.settings.StaticColon {
			key += "/" + strconv.Itoa(int(clockColonOpacity(now)))
		}
		if state.lastFrame != key {
			updates = append(updates, update{context, state, state.settings, key})
		}
	}
	p.mu.RUnlock()
	type look struct {
		settings clockSettings
		sf       surface
	}
	frames := make(map[look][]byte)
	for _, u := range updates {
		key := look{u.settings, surfaceOf(u.context)}
		frame := frames[key]
		if frame == nil {
			var err error
			frame, err = renderClock(now, u.settings, key.sf)
			if err != nil {
				log.Printf("Clock render: %v", err)
				continue
			}
			frames[key] = frame
		}
		if err := p.sd.SetImage(u.context, frame); err != nil {
			log.Printf("Clock SetImage: %v", err)
			continue
		}
		p.mu.Lock()
		if p.clockContexts[u.context] == u.state {
			u.state.lastFrame = u.key
		}
		p.mu.Unlock()
	}
}

# streamdeck-core

The code that [lhm-streamdeck](https://github.com/moeilijk/lhm-streamdeck) and [hwinfo-streamdeck](https://github.com/moeilijk/hwinfo-streamdeck) share. It computes and draws: tiles, the dial, thresholds, graphs and the Stream Deck protocol. A plugin brings the sensor data.

A plugin implements `plugin.Product`, hands it over with `plugin.Use` and gets a running plugin from `plugin.NewPlugin`.

This is not a plugin on its own. Install one of the two plugins above.

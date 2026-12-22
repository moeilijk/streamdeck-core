# streamdeck-core

The code that [lhm-streamdeck](https://github.com/moeilijk/lhm-streamdeck) and [hwinfo-streamdeck](https://github.com/moeilijk/hwinfo-streamdeck) share. It computes and draws: tiles, the dial, thresholds, graphs and the Stream Deck protocol. A plugin brings the sensor data.

A plugin implements `plugin.Product`, hands it over with `plugin.Use` and gets a running plugin from `plugin.NewPlugin`.

This is not a plugin on its own. Install one of the two plugins above.

## How a plugin uses it

A plugin imports the Go packages `graph`, `service`, `streamdeck` and `plugin` as a module and names a tag of this repository in its `go.mod`. The Property Inspector pages, and the scripts and integration tests that name no product, are files of this repository too. `make core-assets` in a plugin puts them in place there. They are in the `.gitignore` of the plugin and are never committed there.

Every build, test, deploy and release of a plugin starts with `make core-assets` and fetches the newest tag. A change to a shared file or package is made here, and reaches the plugins with a tag.

To try a change before it has a tag, build the plugin against a local checkout:

```sh
CORE_DIR=../streamdeck-core make verify
```

That puts the files of the checkout in place and a `replace` in the `go.mod` of the plugin. The next build without `CORE_DIR` fetches the newest tag again and drops the `replace`.

import mapboxgl from "mapbox-gl";

/**
 * Arabic on the map.
 *
 * Mapbox GL lays text out one glyph after another, left to right. Arabic
 * runs right to left and its letters join, so without Mapbox's right-to-left
 * text plugin a name like بيروت is drawn as five separate letters in reverse
 * order - on the base map's own labels (streets and places that have only an
 * Arabic name) and on anything the app labels itself. The plugin is a
 * separate script; `lazy` fetches it only when a label needs it.
 *
 * It may be set once a page: both maps call this, whichever opens first.
 */
const RTL_TEXT_PLUGIN = "https://api.mapbox.com/mapbox-gl-js/plugins/mapbox-gl-rtl-text/v0.3.0/mapbox-gl-rtl-text.js";

export function enableRtlText(): void {
  try {
    if (mapboxgl.getRTLTextPluginStatus() !== "unavailable") return;
    mapboxgl.setRTLTextPlugin(RTL_TEXT_PLUGIN, err => {
      if (err) console.warn("[map] the right-to-left text plugin did not load; Arabic labels will be drawn unjoined:", err);
    }, true);
  } catch (err) {
    console.warn("[map] could not set the right-to-left text plugin:", err);
  }
}

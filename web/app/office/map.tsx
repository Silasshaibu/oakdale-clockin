"use client";
import { useEffect, useRef } from "react";
import "leaflet/dist/leaflet.css";
export function GateMap({
  lat,
  lng,
  radius,
  point,
  onPick,
}: {
  lat: number;
  lng: number;
  radius: number;
  point?: [number, number];
  onPick?: (a: number, b: number) => void;
}) {
  const host = useRef<HTMLDivElement>(null),
    pick = useRef(onPick);
  pick.current = onPick;
  const a = point?.[0],
    b = point?.[1];
  useEffect(() => {
    let active = true,
      cleanup = () => {};
    import("leaflet").then((L) => {
      if (!host.current || !active) return;
      const map = L.map(host.current, { scrollWheelZoom: false }).setView(
        [lat, lng],
        17,
      );
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution:
          '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      }).addTo(map);
      const gate = L.circle([lat, lng], {
        radius,
        color: "#17654b",
        weight: 2,
      }).addTo(map);
      const bounds = gate.getBounds();
      if (a != null && b != null) {
        L.circleMarker([a, b], { radius: 7, color: "#b55120", fillOpacity: 1 })
          .addTo(map)
          .bindTooltip("Recorded location");
        bounds.extend([a, b]);
      }
      map.fitBounds(bounds, { padding: [12, 12], maxZoom: 18 });
      map.on("click", (e) => pick.current?.(e.latlng.lat, e.latlng.lng));
      cleanup = () => map.remove();
    });
    return () => {
      active = false;
      cleanup();
    };
  }, [lat, lng, radius, a, b]);
  return <div className="map" ref={host} aria-label="School geofence map" />;
}

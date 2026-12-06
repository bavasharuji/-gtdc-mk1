
# GTDC MK-I — Gas Turbine Design Club Portal

A dependency-free, responsive web portal and member platform for the **GTDC MK-I** 500N micro gas turbine program.

**Live Site:** [https://bavasharuji.github.io/-gtdc-mk1/](https://bavasharuji.github.io/-gtdc-mk1/)

## Open

Open `index.html` directly, or serve the folder locally:

```sh
python3 -m http.server 8080
```

Then visit `http://localhost:8080`.

## Included

- Original MK-I technical content and specifications
- Custom lightweight SVG engine illustration (no stock or AI imagery)
- Accessible engine simulator with presets, throttle, power state, telemetry, and station inspection
- Engineering process tabs and expandable hardware programs
- Filterable directory of all 12 divisions and faculty propulsion mentors
- Copy and Markdown download for the technical baseline
- Upcoming session dates calculated in `Asia/Kolkata`, persistent RSVPs, and `.ics` calendar downloads
- Validated application form that prepares a transparent email draft (no fake backend submission)
- Members lounge supporting local browser mode and optional Supabase cloud mode (see [`README-SUPABASE.md`](./README-SUPABASE.md))
- Mobile navigation, active section states, keyboard support, reduced-motion support, and print styles

## Files

- `index.html` — semantic content, page structure, and Supabase configuration
- `styles.css` — responsive design system and animation
- `app.js` — interactive engine visualization, member portal logic, and state handling
- `sw.js` & `manifest.webmanifest` — Progressive Web App (PWA) manifest and offline caching
- `assets/` — local SVG artwork and favicon
- `GTDC-MK-I-standalone.html` — self-contained single-file build of the portal
- `README-SUPABASE.md` — optional Supabase cloud setup and Row Level Security schema

The engine simulator is an educational visualization, not a control system or validated thermodynamic solver. Performance values are project design targets from the supplied source page.

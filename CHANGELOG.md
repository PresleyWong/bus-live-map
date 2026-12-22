# Changelog

Notable changes to Bas Mana?, newest first. Each release lists what users will notice, then the details for developers.

## 2026-12-22

### For users

**New look**
- The arrival time, clock time and whether the bus is late now come first. The app, map included, follows your phone's light or dark setting.
- It fits every screen, from small phones to tablets, and works with the phone held sideways.
- Drag the panel up for more, or down for a small live card and a clear map.
- "To the MRT" and "Going home" are side by side, and your stop stays visible beside the panel.
- New app icon.
- The map opens with the next bus and your stop together, and keeps both in view until you move it. The next bus is orange.
- The first time you open the app, it asks which stop is yours.
- Tapping a direction changes it for that day only. The app goes back to choosing for you the next day.
- The panel no longer repeats itself, and the route name fits on a phone.
- **Help** under Options opens the user guide.
- Set the alert to 5, 10 or 15 minutes with one tap.
- The bus list is easier to read: "10 min" stays together, and only live buses carry a label.
- Changing your stop starts at your current one, and says so when a search finds nothing.
- The bus tag on the map and the alert say "Now" instead of "0 min", and your stop's name moves aside when a bus tag needs the space.

**More accurate**
- See how late or early each live bus really is, and which trip it does next.
- Friday and public holiday times are correct. Two timetables were being mixed together.
- Buses no longer jump to the wrong part of the route where it uses the same road twice.
- Late departures stay listed until their bus has left.

**More reliable**
- Alerts use the timetable when no live bus is on its way.
- Each alert is for one bus. Tapping **Got it** turns it off, so it no longer goes off again for later buses.
- The app tells you when notifications are blocked, and that it must stay open for alerts.
- The app no longer says "Offline" when the bus service is only busy for a moment.
- Updates install properly. Some phones could get stuck on an old version.
- "No bus on the road to follow yet" now shows in full map view too.
- Screen readers hear when the next bus changes or gets close. Pop-ups work with the keyboard, and the map no longer flies around when your phone is set to reduce motion.
- The browser tab keeps the name "Bas Mana?" instead of changing to "T801 Live 3D".

### For developers

**Added**
- `js/timetable.js` matches live trip IDs to the timetable and links each bus's runs. All 6 trip changes in the recording matched.
- Tests (`npm test`), a user guide and separate developer docs.
- Side-panel layouts, 44 px touch targets, safe-area spacing, and an Android notification badge.

**Fixed**
- `calendar_dates.txt` exceptions are applied: 32 or 38 Friday departures instead of 63.
- Loop placement uses trip timing and the heading of stopped buses. Wrong placements on first open fell from 5.4% to 0.7%.
- Polling is about every 30 s, within the limit of 4 requests a minute. HTTP 429 is treated as brief, and requests time out after 15 s.
- The service worker skips the browser cache when installing.
- Alert keys include the date, implausible GPS timestamps are dropped, and polling waits for the route to load.

**Changed**
- Timetable rows use each trip's own running time. Live arrival times don't, because that made them less accurate.
- The timetable refresh runs daily and commits only real changes.
- System fonts replace Google Fonts.
- The map's dark colours follow `prefers-color-scheme` instead of the sun. In light mode the sun still sets the shadows.
- The OpenStreetMap and OpenFreeMap credit is visible on the map, as their terms ask.
- T801's default stop is now only a labelled example. Anyone who has never picked a stop is asked when the app opens, including current users.

Figures come from 14 minutes of the live feed on 22 December 2026 (from 8:55 am, 153 trips on all MRT feeder routes).

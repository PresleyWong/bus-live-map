# Changelog

Notable changes to Bas Mana?, newest first.

## 2026-12-22

### New look
- An Apple Maps-style interface that follows the phone's light or dark setting. The arrival time, clock time and
  punctuality now come first.
- Fits every screen from small phones to tablets. Short phones show the arrival, direction and alert first, and phones held
  sideways and tablets get a side panel, so the map and its buttons are no longer covered.
- The panel follows your finger when dragged. Buttons are at least 44 px, and notches and rounded corners are avoided.
- New app icon: a map pin with a bus inside, readable at small sizes. Android notifications get a matching status bar icon.
- Collapsing the panel leaves a compact live card, so the map stays clear.
- "To the MRT" and "Going home" are side by side instead of behind a swap button.
- Your stop and the bus are centred in the part of the map the panel does not cover.
- Uses the device's own font (Apple's on Apple devices), so nothing is downloaded from Google Fonts.

### Accuracy
Bus location and time accuracy. Figures come from 14 minutes of the live feed recorded on
22 December 2026 from 8:55 am, across 153 trips on all MRT feeder routes.

### Added
- **Real delays.** The app matches each live bus to its timetabled trip and shows how late or early it is running.
- **The bus's actual next trip.** After its loop, a bus is shown on the trip it is booked for, not the nearest guess.
  All 6 trip changes in the recording matched.
- **Overdue departures stay listed** under "Going home" while their bus is still on its way back to the station.
- **Timetable alerts.** If no live bus is heading to your stop, the alert uses the timetable and says so.
- Automated tests: `npm test`.

### Fixed
- **Friday and public holiday timetables.** Weekday and weekend trips were mixed together, listing 63 Friday
  departures instead of 32 or 38.
- **Buses shown on the wrong part of the loop** where the route uses the same road twice. Right after opening the
  app this affected 5.4% of positions; it is now 0.7%.
- **False "Offline" status.** The app asked for data more often than the service allows and was refused. It now asks
  about every 30 seconds, when new positions are due, and treats a refusal as brief.
- **Alerts that did not repeat on later days** for the same departure.
- Live updates could stop for good if one request never finished.
- Buses reporting a broken clock are ignored.
- An installed app could stay stuck on old files after an update.
- A crash when the page became visible before the route had loaded.

### Changed
- Timetable rows use each trip's own running time (30 to 40 minutes on weekdays) instead of 34 minutes for all.
  Live arrival times do not: buses slow down less at busy times than the timetable allows, and using it made them less accurate.
- The timetable is refreshed daily instead of weekly, and saved only when it really changed.

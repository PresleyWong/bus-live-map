# Deploying Bus Live 3D to GitHub Pages

No coding or command line needed. You only need a free GitHub account and a web browser
(Chrome or Edge on a computer works best for uploading).

## 1. Create the repository

1. Sign in at https://github.com (or sign up for free).
2. Click the **+** at the top right → **New repository**.
3. Repository name: `bus-live-map` (any name works; it becomes part of the web address).
4. Choose **Public**. Free GitHub Pages only works on public repositories.
5. Leave "Add a README" **unticked**, then click **Create repository**.

## 2. Upload the files

1. Unzip `bus-live-map-github.zip` on your computer. You get a folder called `bus-live-map`.
2. Open that folder. You should see `index.html`, `sw.js`, `manifest.webmanifest`,
   and the folders `css`, `js`, `data`, `vendor`, `icons`, `scripts`, `.github`.
3. On your new (empty) repository page, click the link **uploading an existing file**.
4. Select **everything inside** the folder (Ctrl+A / Cmd+A) and drag it onto the upload area.
   Drag the *contents*, not the `bus-live-map` folder itself, so `index.html` ends up at the top level.
5. Wait until all files are listed, then click **Commit changes** at the bottom.

Check: the repository's main page should show `index.html` in the file list (not inside a sub-folder).

> On a Mac, files starting with a dot (`.github`, `.nojekyll`) are hidden in Finder.
> Press **Cmd+Shift+.** to show them before selecting. They are optional: the app works without them,
> you just lose the weekly timetable refresh.

## 3. Turn on GitHub Pages

1. In the repository, click **Settings** → **Pages** (left menu).
2. Under **Build and deployment**, set Source to **Deploy from a branch**.
3. Branch: **main**, folder: **/ (root)** → **Save**.
4. Wait 1 to 2 minutes and refresh the page. A box appears: "Your site is live at
   `https://<your-username>.github.io/bus-live-map/`".

## 4. Install it on your phone

**Android (Chrome):** open the link → menu ⋮ → **Install app** (or **Add to Home screen**).

**iPhone (Safari):** open the link → Share button → **Add to Home Screen**.
On iPhone, notifications only work when you open the app from the Home Screen icon (iOS 16.4 or newer).

Then in the app: tap the bell to turn on the alert and **Allow** notifications when asked.

## 5. Weekly timetable refresh (optional)

The file `.github/workflows/refresh-data.yml` rebuilds `data/T801.json` from data.gov.my every Monday at 3 AM.

1. Open the **Actions** tab. If GitHub asks, click **I understand my workflows, go ahead and enable them**.
2. To run it right away: **Refresh timetable data** → **Run workflow**.
3. If it fails with a permission error: **Settings** → **Actions** → **General** →
   **Workflow permissions** → **Read and write permissions** → **Save**.

## Updating the app later

Upload the changed files the same way (**Add file** → **Upload files**), drag them in and commit.
GitHub replaces files with the same name. The site updates in about a minute.
The installed app picks up the new version after you open it once and then close and reopen it.

## Troubleshooting

- **404 page:** `index.html` is not at the top level of the repository, or Pages is not set to `main` / root.
- **Map shows but no buses:** the bus may simply not be running (T801 runs about 6 AM to midnight).
  The top bar shows "Live · N buses" when the feed is working.
- **No alert sound:** tap the bell once while the app is open; phones only allow sound after a tap.

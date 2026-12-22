# Deployment

For whoever runs the site. The app is static files, so any https host works; these steps use GitHub Pages.

- [Release an update](#release-an-update)
- [Roll back](#roll-back)
- [Host your own copy](#host-your-own-copy)
- [Troubleshooting](#troubleshooting)

## Release an update

Anything merged into `main` goes live.

1. On a branch, raise `VERSION` in `sw.js` if any app file changed. Without this, installed apps keep the old files.
2. Add the change to [CHANGELOG.md](../CHANGELOG.md) and run `npm test`.
3. Push the branch, open a pull request and merge it.
4. After a few minutes, check that the new version is live:

   ```sh
   curl -s https://presleywong.github.io/bus-live-map/sw.js | grep -o "blm-v[0-9]*"
   ```
5. Open the app twice (users get an update on the second open) and check that it shows live buses.

A GitHub release or tag is optional and doesn't affect the site.

## Roll back

Open the merged pull request on GitHub, click **Revert**, and merge the pull request it creates.
If the revert brings back an older `VERSION`, that's fine: any change to `sw.js` makes installed apps update.

## Host your own copy

No command line needed, just a free GitHub account and a browser on a computer.

### 1. Create the repository

1. Sign in at https://github.com (or sign up for free).
2. Click the **+** at the top right → **New repository**.
3. Repository name: `bus-live-map` (any name works; it becomes part of the web address).
4. Choose **Public**. Free GitHub Pages only works on public repositories.
5. Leave "Add a README" **unticked**, then click **Create repository**.

### 2. Upload the files

1. On this project's GitHub page, click **Code** → **Download ZIP**, then unzip it.
2. Open that folder. You should see `index.html`, `sw.js`, `manifest.webmanifest`,
   and the folders `css`, `js`, `data`, `vendor`, `icons`, `scripts`, `.github`.
3. On your new (empty) repository page, click the link **uploading an existing file**.
4. Select **everything inside** the folder (Ctrl+A / Cmd+A) and drag it onto the upload area.
   Drag the *contents*, not the folder itself, so `index.html` ends up at the top level.
5. Wait until all files are listed, then click **Commit changes** at the bottom.

Check: the repository's main page should show `index.html` in the file list (not inside a sub-folder).

> On a Mac, files starting with a dot (`.github`, `.nojekyll`) are hidden in Finder.
> Press **Cmd+Shift+.** to show them before selecting. They are optional: the app works without them,
> you just lose the daily timetable refresh.

### 3. Turn on GitHub Pages

1. In the repository, click **Settings** → **Pages** (left menu).
2. Under **Build and deployment**, set Source to **Deploy from a branch**.
3. Branch: **main**, folder: **/ (root)** → **Save**.
4. Wait 1 to 2 minutes and refresh the page. A box appears: "Your site is live at
   `https://<your-username>.github.io/bus-live-map/`".

### 4. Daily timetable refresh (optional)

The file `.github/workflows/refresh-data.yml` rebuilds `data/T801.json` from data.gov.my every day at 3 AM.

1. Open the **Actions** tab. If GitHub asks, click **I understand my workflows, go ahead and enable them**.
2. To run it right away: **Refresh timetable data** → **Run workflow**.
3. If it fails with a permission error: **Settings** → **Actions** → **General** →
   **Workflow permissions** → **Read and write permissions** → **Save**.

## Troubleshooting

- **404 page:** `index.html` is not at the top level of the repository, or Pages is not set to `main` / root.
- **Old version still showing:** GitHub Pages lets browsers keep files for 10 minutes. After that, check that `VERSION` in `sw.js` was raised.
- **Timetable refresh fails:** open the failed run in the **Actions** tab. Permission errors are covered in step 4 above.

For problems using the app, see the [user guide](user-guide.md#something-not-working).

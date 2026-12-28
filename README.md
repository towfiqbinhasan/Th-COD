# Th-COD — IRON FRONT: Dawnbreak

An original browser FPS built with Three.js and WebAudio: 13 story missions across four acts, enterable furnished houses with rooftop stairs, hidden intel files that unlock a secret ending, drivable jeep / APC / tank / helicopter, procedural orchestral soundtrack, and a selectable primary weapon and time of day.

## Play locally

The game must be served over HTTP (it will not run from `file://`):

```bash
./start.sh            # or: python3 -m http.server 8765
```

Then open http://localhost:8765.

## Controls

WASD move · Mouse aim · LMB fire · RMB aim down sights · R reload · 1/2/3 weapons · G grenade · E interact / enter vehicle · 4 drone · 5 artillery · V inspect · Esc pause

## Online multiplayer

Free-for-all for up to 8 players, built on [Supabase](https://supabase.com) (email/password accounts plus realtime rooms; no tables needed).

1. Create a free Supabase project.
2. Under **Authentication → Providers → Email**, turn off "Confirm email" if players should be able to play right after signing up.
3. Copy the Project URL and the `anon` public key into `SB_URL` / `SB_KEY` near the `ONLINE MULTIPLAYER` section of `src/game.js`.
4. For the **REVIEWS ★** screen, paste [`supabase/reviews.sql`](supabase/reviews.sql) into **SQL Editor** and run it once.

Developed by **TH Team** · Designed by **MD. TOWFIQ BIN HASAN** — [towfiqbinhasan.com](https://towfiqbinhasan.com)

Soldier face: "Lee Perry-Smith" head scan by Infinite-Realities, licensed CC BY 3.0 (via the three.js examples).

## Android app

`android/` is a tiny full-screen WebView app around the live site, so it always runs the latest version
(internet required). The signed APK is published at `download/IronFront.apk` and linked from the menu.

Rebuild (JDK 21 + Android SDK 35 + Gradle 8.9):

```sh
cd android && echo "sdk.dir=$ANDROID_HOME" > local.properties && gradle assembleRelease
cp app/build/outputs/apk/release/app-release.apk ../download/IronFront.apk
```

The release signing key is read from `~/.android-build/keystore.properties` and must never be committed.
Keep a backup of it: phones only accept updates signed with the same key.

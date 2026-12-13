# Present

Face-only attendance for a supervised kiosk. Staff enroll people, start a class or shift with a selected roster, and open the kiosk. A successful scan records one check-in per person per session.

The Next.js app handles the camera and staff workspace. The Go API runs YuNet and SFace locally with ONNX Runtime. PostgreSQL and pgvector compare 128-dimensional face embeddings with exact cosine search over the active roster.

**Live demo:** [facial-attendance-two.vercel.app](https://facial-attendance-two.vercel.app). The API runs on Render's free plan, so the first request after a quiet period can take about a minute.

## Run locally

You need Go 1.26 or newer with CGO and a C compiler, Node.js 20.9 or newer, and PostgreSQL with pgvector. The launcher can use the shared library bundled with the Go ONNX wrapper on Apple Silicon and Linux ARM64. On other supported systems, set `ORT_LIBRARY` to the absolute path of an ONNX Runtime 1.31 shared library for your architecture.

```sh
./scripts/setup
./scripts/dev
```

Open [http://localhost:3000](http://localhost:3000) and sign in with the admin ID `admin` and the generated password in `.local/admin-password`. Run `cat .local/admin-password` in your terminal to read it. Setup downloads and verifies the pinned face models. The app starts its own loopback-only PostgreSQL instance on port 55473 and stores local data under `.local/`.

To use another PostgreSQL database, set `DATABASE_URL` before starting the app. The API initializes its schema on startup. The configured database needs the `vector` extension or permission to create it. Use a database dedicated to this app.

Press Ctrl+C to stop Next.js and Go. Run `./scripts/db stop` to stop the local PostgreSQL instance. The database retains its data across restarts.

## Check in

1. Sign in as the admin and enroll each person with three clear photos. Capture the front and slight angles using the webcam, or upload JPEG or PNG photos. Confirm the person has agreed to facial enrollment before saving. Use **Add for staff check-in** for people who will check in without a face scan.
2. Start a session and select its roster. Open the kiosk and enable the camera. The kiosk starts scanning automatically. Opening it switches that browser from staff access to kiosk access. Use a separate browser profile if staff need to monitor attendance while the kiosk runs.
3. Return to **Sessions** to close the session, download a CSV, or record a manual correction. Corrections require a reason and show up in the session history. Use **People** to remove a person's biometric templates.

## Configuration

| Setting | Default | Purpose |
| --- | --- | --- |
| `PG_PORT` | `55473` | Port for the project’s local PostgreSQL instance |
| `API_PORT` | `8080` | Go API port on loopback |
| `PORT` | Unset | When set and `API_ADDR` is not, the Go API listens on all interfaces at this port |
| `WEB_PORT` | `3000` | Next.js port on localhost |
| `ADMIN_USERNAME` | `admin` | Admin ID for staff sign-in |
| `ADMIN_PASSWORD` | Generated during setup | Admin password, at least 12 characters |
| `MATCH_THRESHOLD` | `0.48` | Minimum cosine similarity for check-in |
| `MATCH_MARGIN` | `0.06` | Minimum gap to the next distinct person |
| `ORT_LIBRARY` | ARM64 library from the Go wrapper | Override the native runtime path |

The match settings are pilot defaults. Measure false identifications and failures to identify on your camera and roster before using attendance records for decisions. First check-in feedback depends on camera quality, frame capture, model inference, search, and the database write.

## Deploy

The hosted setup runs the Next.js app on Vercel, the Go API on Render and the database on Neon.

- **Database (Neon):** create a Postgres database. Neon includes pgvector, and the API creates the extension and schema on its first start. Use the direct connection string, not the `-pooler` one, because the API keeps its own connection pool.
- **API (Render):** create a Docker web service from this repository with `backend/Dockerfile` and the `backend` folder as the build context. The image downloads and verifies ONNX Runtime 1.31 and both face models. Set `DATABASE_URL`, `ADMIN_USERNAME`, `ADMIN_PASSWORD` and `APP_ORIGIN` (the Vercel URL, with no trailing slash). Use `/api/health` as the health check path.
- **Web (Vercel):** import the repository with `web` as the root directory and set `API_URL` to the Render URL. Next.js rewrites `/api/*` to the API, so the session cookie stays on the Vercel domain.

Render's free plan sleeps after 15 minutes without traffic, so the first request after a pause can take about a minute. Its small CPU share also makes each face scan slower than on a laptop. A paid instance removes both delays.

## Biometric data

The Go API processes photos in memory and stores embeddings with restricted application access. The local database stores searchable embeddings on disk. Use disk and backup encryption, restrict machine and database access, and define a biometric retention policy for real use. Use HTTPS for camera access away from localhost. This version requires a supervised kiosk. Evaluate presentation attack detection on your hardware before an unattended rollout.

YuNet uses the [MIT license](https://github.com/opencv/opencv_zoo/blob/main/models/face_detection_yunet/LICENSE). SFace uses the [Apache 2.0 license](https://github.com/opencv/opencv_zoo/blob/main/models/face_recognition_sface/LICENSE).

# Present

Face attendance, working hours and salaries for a small team. The admin adds employees, starts a session for the day, and opens the kiosk. Employees scan their face to check in, take breaks and check out. The app turns those times into daily and monthly hours, and the hours into the salary to pay.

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

## Daily use

1. **Employees:** add each person's details, salary and three clear face photos. Photos can come from the webcam, a phone's front or back camera, or JPEG and PNG files. Confirm the person has agreed to facial enrollment before saving.
2. **Overview:** start a session, choose who is working, and open the kiosk. The kiosk runs on your admin login, so **Back** returns to the dashboard without signing in again. Anyone at the kiosk can do the same and see salaries, so keep the kiosk supervised. Opening the kiosk keeps that browser signed in for 24 hours.
3. **Kiosk:** the employee picks Check in, Start break, End break or Check out, then looks at the camera. The kiosk returns to Check in after each scan.
4. **Attendance:** close the session at the end of the day. Anyone still checked in is checked out at the time you enter. Use the pencil to correct times. Each correction needs a reason and is kept in the session history.
5. **Payments:** at month end, open an employee to see their days, hours and salary, then mark them as paid.

Deleting an employee erases their face data and removes them from the directory. Past hours and payments stay. An employee who was never on a session is erased completely.

## How hours and salaries are calculated

- **Working time** is check-out minus check-in, minus breaks, using whole minutes as shown on the clock. A shift belongs to the day it started on. A shift without a check-out counts as zero until you add the time.
- **Hourly pay** is the rate × all hours worked.
- **Daily pay** is the rate × hours worked ÷ hours in a full day.
- **Monthly pay** is the salary × hours worked ÷ (working days in the month × hours in a full day).
- **Overtime** is time beyond a full day, for daily and monthly pay. It is paid at the employee's overtime rate, or not at all when no rate is set. A long day does not make up for a short one.

Working days start as every day of the month except Sundays. Lower the number on the Payments page for holidays. Marking a month as paid stores the figures used, so later corrections show up as a difference and never change the record. A new pay rate applies to every month that is not yet marked as paid.

The rules are in `backend/internal/payroll`. Run `go test ./...` in `backend` to check them.

## Configuration

| Setting | Default | Purpose |
| --- | --- | --- |
| `PG_PORT` | `55473` | Port for the project’s local PostgreSQL instance |
| `API_PORT` | `8080` | Go API port on loopback |
| `PORT` | Unset | When set and `API_ADDR` is not, the Go API listens on all interfaces at this port |
| `WEB_PORT` | `3000` | Next.js port on localhost |
| `ADMIN_USERNAME` | `admin` | Admin ID for staff sign-in |
| `ADMIN_PASSWORD` | Generated during setup | Admin password, at least 12 characters |
| `BUSINESS_TIMEZONE` | `Asia/Kolkata` | Decides which day and month a shift belongs to |
| `CURRENCY` | `INR` | Three-letter currency code for salaries |
| `MATCH_THRESHOLD` | `0.48` | Minimum cosine similarity for check-in |
| `MATCH_MARGIN` | `0.06` | Minimum gap to the next distinct person |
| `ORT_LIBRARY` | ARM64 library from the Go wrapper | Override the native runtime path |

The match settings are pilot defaults. Measure false identifications and failures to identify on your camera and roster before using attendance records for decisions. Feedback after each scan depends on camera quality, frame capture, model inference, search, and the database write.

## Deploy

The hosted setup runs the Next.js app on Vercel, the Go API on Render and the database on Neon.

- **Database (Neon):** create a Postgres database. Neon includes pgvector, and the API creates the extension and schema on its first start. Use the direct connection string, not the `-pooler` one, because the API keeps its own connection pool.
- **API (Render):** create a Docker web service from this repository with `backend/Dockerfile` and the `backend` folder as the build context. The image downloads and verifies ONNX Runtime 1.31 and both face models. Set `DATABASE_URL`, `ADMIN_USERNAME`, `ADMIN_PASSWORD` and `APP_ORIGIN` (the Vercel URL, with no trailing slash). Use `/api/health` as the health check path.
- **Web (Vercel):** import the repository with `web` as the root directory and set `API_URL` to the Render URL. Next.js rewrites `/api/*` to the API, so the session cookie stays on the Vercel domain.

Render's free plan sleeps after 15 minutes without traffic, so the first request after a pause can take about a minute. Its small CPU share also makes each face scan slower than on a laptop. A paid instance removes both delays.

## Biometric data

The Go API processes photos in memory and stores embeddings with restricted application access. The local database stores searchable embeddings on disk. Use disk and backup encryption, restrict machine and database access, and define a biometric retention policy for real use. Use HTTPS for camera access away from localhost. This version requires a supervised kiosk. Evaluate presentation attack detection on your hardware before an unattended rollout.

YuNet uses the [MIT license](https://github.com/opencv/opencv_zoo/blob/main/models/face_detection_yunet/LICENSE). SFace uses the [Apache 2.0 license](https://github.com/opencv/opencv_zoo/blob/main/models/face_recognition_sface/LICENSE).

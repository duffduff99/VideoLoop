import { spawn } from "child_process";
import { createHash } from "crypto";
import { createReadStream } from "fs";
import fs from "fs/promises";
import path from "path";
import { prisma } from "./db";
import { getFeedDefs, listFeedItems, MEDIA_ROOT, mediaType, resolveMediaPath } from "./feeds";

// Small JPEG previews for the home screen and the favorites gallery, made with
// ffmpeg and stored next to the database. They are made one at a time, at low
// priority, in the background: nothing ever waits for one. Until a thumbnail
// exists the app falls back to showing the file itself.
const THUMB_DIR = process.env.THUMB_DIR || "/data/thumbs";
const WIDTH = 480;
// The home screen only needs a selection of covers per feed, not every file.
const PER_FEED = 30;
const SWEEP_EVERY_MS = 60 * 60 * 1000;
const TIMEOUT_MS = 30 * 1000;

interface Job {
  feed: string;
  path: string;
}

let available = true; // false once ffmpeg turns out not to be installed
let running = false;
let lastSweep = 0;
let index: Promise<Set<string>> | null = null; // names of the existing thumbnails
const requested: Job[] = []; // asked for by a page; done before the sweep's own work
const failed = new Set<string>(); // files ffmpeg can't read; retried after a restart

const nameFor = (abs: string) =>
  createHash("sha1").update(path.relative(path.resolve(MEDIA_ROOT), abs)).digest("hex") + ".jpg";

function existing(): Promise<Set<string>> {
  index ??= fs.readdir(THUMB_DIR).then(
    (names) => new Set(names.filter((n) => n.endsWith(".jpg") && !n.startsWith("tmp-"))),
    () => new Set<string>()
  );
  return index;
}

const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

export function thumbUrl(feed: string, itemPath: string): string {
  return `/api/thumb/${encodeURIComponent(feed)}/${encodePath(itemPath)}`;
}

// The items that already have a thumbnail.
export async function withThumbs<T extends Job>(items: T[]): Promise<T[]> {
  const have = await existing();
  if (have.size === 0 || items.length === 0) return [];
  const base = await resolveMediaPath(items[0].feed, ".");
  if (!base) return [];
  return items.filter((i) => have.has(nameFor(path.resolve(base, i.path))));
}

// The thumbnail file for a media file, or null if there isn't an up-to-date one.
export async function findThumb(abs: string): Promise<string | null> {
  const file = path.join(THUMB_DIR, nameFor(abs));
  try {
    const [thumb, source] = await Promise.all([fs.stat(file), fs.stat(abs)]);
    // A thumbnail carries its source's timestamp, so a replaced file is noticed.
    return Math.abs(thumb.mtimeMs - source.mtimeMs) < 2000 ? file : null;
  } catch {
    return null;
  }
}

export function requestThumb(feed: string, itemPath: string): void {
  if (!available || requested.length >= 500) return;
  if (requested.some((j) => j.feed === feed && j.path === itemPath)) return;
  requested.push({ feed, path: itemPath });
  start();
}

// Called when the app is opened: tops up the thumbnails at most once an hour.
export function sweepThumbs(): void {
  if (available && Date.now() - lastSweep > SWEEP_EVERY_MS) start();
}

function start(): void {
  if (running) return;
  running = true;
  work()
    .catch((err) => console.error("[thumbs]", err))
    .finally(() => {
      running = false;
      if (available && requested.length) start();
    });
}

async function work(): Promise<void> {
  await fs.mkdir(THUMB_DIR, { recursive: true });
  await drainRequested();
  if (Date.now() - lastSweep <= SWEEP_EVERY_MS) return;
  lastSweep = Date.now();

  for (const job of await sweepJobs()) {
    await drainRequested();
    if (!available) return;
    await make(job);
  }
}

async function drainRequested(): Promise<void> {
  for (let job = requested.shift(); job && available; job = requested.shift()) await make(job);
}

// Favorites first, then random picks from each feed until it has PER_FEED.
async function sweepJobs(): Promise<Job[]> {
  const jobs: Job[] = await prisma.favorite.findMany({
    distinct: ["feed", "path"],
    select: { feed: true, path: true },
  });
  for (const { name } of await getFeedDefs()) {
    const items = await listFeedItems(name);
    const done = new Set((await withThumbs(items)).map((i) => i.path));
    const todo = items.filter((i) => !done.has(i.path));
    for (let n = done.size; n < PER_FEED && todo.length; n++) {
      const [pick] = todo.splice(Math.floor(Math.random() * todo.length), 1);
      jobs.push({ feed: name, path: pick.path });
    }
  }
  return jobs;
}

async function make(job: Job): Promise<void> {
  const abs = await resolveMediaPath(job.feed, job.path);
  if (!abs || failed.has(abs) || (await findThumb(abs))) return;
  const type = mediaType(path.extname(abs).toLowerCase());
  const source = await fs.stat(abs).catch(() => null);
  if (!type || !source?.isFile()) return;

  const name = nameFor(abs);
  const tmp = path.join(THUMB_DIR, `tmp-${name}`);
  try {
    // Two seconds in skips black intros; very short clips use their first frame.
    const ok =
      type === "video"
        ? (await ffmpeg(abs, tmp, { seek: 2 })) || (await ffmpeg(abs, tmp, { seek: 0 }))
        : await imageThumb(abs, tmp);
    if (!ok) {
      if (available) failed.add(abs);
      return;
    }
    await fs.utimes(tmp, source.mtime, source.mtime);
    await fs.rename(tmp, path.join(THUMB_DIR, name));
    (await existing()).add(name);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

// Phone photos are often stored sideways with a "rotate me" EXIF tag. ffmpeg
// versions differ in whether they apply it, so it is always done here.
const EXIF_TRANSFORM: Record<number, string> = {
  2: "hflip,",
  3: "hflip,vflip,",
  4: "vflip,",
  5: "transpose=0,",
  6: "transpose=1,",
  7: "transpose=3,",
  8: "transpose=2,",
};

async function imageThumb(abs: string, out: string): Promise<boolean> {
  let transform = "";
  if (/\.jpe?g$/i.test(abs)) {
    const file = await fs.open(abs);
    try {
      const { buffer, bytesRead } = await file.read(Buffer.alloc(128 * 1024), 0, 128 * 1024, 0);
      transform = EXIF_TRANSFORM[exifOrientation(buffer.subarray(0, bytesRead))] ?? "";
    } finally {
      await file.close();
    }
  }
  // AVIF needs seeking. Everything else is piped in, because ffmpeg would
  // treat an image called "50%d.jpg" as a numbered sequence.
  return ffmpeg(abs, out, { transform, image: true, pipe: !/\.avif$/i.test(abs) });
}

function exifOrientation(b: Buffer): number {
  try {
    let p = 2;
    while (p + 4 < b.length && b[p] === 0xff && b[p + 1] !== 0xda) {
      const size = b.readUInt16BE(p + 2);
      if (b[p + 1] === 0xe1 && b.toString("latin1", p + 4, p + 8) === "Exif") {
        const t = p + 10;
        const le = b.toString("latin1", t, t + 2) === "II";
        const u16 = (o: number) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
        const ifd = t + (le ? b.readUInt32LE(t + 4) : b.readUInt32BE(t + 4));
        for (let i = 0; i < u16(ifd); i++) {
          const entry = ifd + 2 + i * 12;
          if (u16(entry) === 0x0112) return u16(entry + 8);
        }
      }
      p += 2 + size;
    }
  } catch {
    /* truncated or malformed EXIF: treat as upright */
  }
  return 1;
}

function ffmpeg(
  input: string,
  out: string,
  opts: { seek?: number; transform?: string; image?: boolean; pipe?: boolean }
): Promise<boolean> {
  const args = ["-n", "10", "ffmpeg", "-v", "error", "-y", "-threads", "1"];
  if (!opts.pipe) args.push("-nostdin");
  if (opts.image) args.push("-noautorotate");
  if (opts.seek) args.push("-ss", String(opts.seek));
  args.push("-i", opts.pipe ? "pipe:0" : input, "-map", "0:v:0", "-frames:v", "1");
  const strip = opts.image ? "sidedata=mode=delete," : "";
  args.push(
    "-vf",
    `${strip}${opts.transform ?? ""}scale='min(${WIDTH},iw)':-2`,
    ...["-map_metadata", "-1", "-pix_fmt", "yuvj420p", "-q:v", "5", "-f", "mjpeg", out]
  );

  return new Promise((resolve) => {
    const proc = spawn("nice", args, { stdio: [opts.pipe ? "pipe" : "ignore", "ignore", "ignore"] });
    const timer = setTimeout(() => proc.kill("SIGKILL"), TIMEOUT_MS);
    const source = opts.pipe ? createReadStream(input) : null;
    if (source && proc.stdin) {
      proc.stdin.on("error", () => {}); // ffmpeg may stop reading early
      source.on("error", () => proc.kill("SIGKILL"));
      source.pipe(proc.stdin);
    }
    const finish = async (code: number | null) => {
      clearTimeout(timer);
      source?.destroy();
      if (code === 127) {
        available = false;
        console.warn("[thumbs] ffmpeg isn't installed; thumbnails are off.");
      }
      const size = code === 0 ? await fs.stat(out).then((s) => s.size, () => 0) : 0;
      resolve(size > 0);
    };
    proc.once("error", () => finish(127));
    proc.once("close", finish);
  });
}

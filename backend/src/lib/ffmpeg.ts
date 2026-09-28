import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

// ffmpeg/ffprobe run with execFile (no shell), fixed argument lists, and hard
// timeouts. Paths passed in are server-generated storage paths, never raw user
// input. If the binaries are missing or the file is malformed we degrade
// gracefully (no thumbnail, duration 0) instead of failing the upload.

const EXEC_OPTS = { timeout: 30_000, maxBuffer: 1024 * 1024 };

// Media tools are intentionally process based. Bound aggregate concurrency so
// several simultaneous uploads cannot spawn an unbounded number of ffmpeg /
// ffprobe children and starve the API host. The container is sized for Node
// plus two single-threaded media processes, so threading is pinned explicitly
// (`-threads 1`) instead of letting the tools auto-size to the host's cores.
const MAX_CONCURRENT_MEDIA_PROCESSES = 2;
let activeMediaProcesses = 0;
const mediaProcessWaiters: Array<() => void> = [];

async function withMediaProcessSlot<T>(operation: () => Promise<T>): Promise<T> {
  // Re-check after every wake-up: a release wakes one waiter, but a caller
  // arriving in between may already have taken the freed slot.
  while (activeMediaProcesses >= MAX_CONCURRENT_MEDIA_PROCESSES) {
    await new Promise<void>((resolve) => mediaProcessWaiters.push(resolve));
  }
  activeMediaProcesses += 1;
  try {
    return await operation();
  } finally {
    activeMediaProcesses -= 1;
    mediaProcessWaiters.shift()?.();
  }
}

let ffmpegChecked: boolean | null = null;
export async function ffmpegAvailable(): Promise<boolean> {
  if (ffmpegChecked !== null) return ffmpegChecked;
  try {
    await execFileAsync('ffprobe', ['-version'], EXEC_OPTS);
    await execFileAsync('ffmpeg', ['-version'], EXEC_OPTS);
    ffmpegChecked = true;
  } catch {
    ffmpegChecked = false;
  }
  return ffmpegChecked;
}

export async function probeDurationSec(absPath: string): Promise<number> {
  if (!(await ffmpegAvailable())) return 0;
  try {
    const { stdout } = await withMediaProcessSlot(() => execFileAsync(
      'ffprobe',
      [
        '-v', 'error',
        '-threads', '1',
        '-show_entries', 'format=duration',
        '-of', 'default=noprint_wrappers=1:nokey=1',
        absPath,
      ],
      EXEC_OPTS,
    ));
    const d = parseFloat(stdout.trim());
    return Number.isFinite(d) && d > 0 ? d : 0;
  } catch {
    return 0;
  }
}

export async function generateThumbnail(videoAbsPath: string, thumbAbsPath: string, atSec: number): Promise<boolean> {
  if (!(await ffmpegAvailable())) return false;
  try {
    // -nostdin: never wait on a terminal; -threads 1: see the concurrency
    // note above (one frame does not justify a thread pool per upload).
    await withMediaProcessSlot(() => execFileAsync(
      'ffmpeg',
      [
        '-nostdin',
        '-y',
        '-threads', '1',
        '-ss', String(Math.max(0, atSec)),
        '-i', videoAbsPath,
        '-frames:v', '1',
        '-vf', "scale='min(640,iw)':-2",
        thumbAbsPath,
      ],
      EXEC_OPTS,
    ));
    return true;
  } catch {
    return false;
  }
}

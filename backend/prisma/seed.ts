// Demo seed — makes the platform instantly browsable.
//
//   npm run seed          # no-op if any user already exists ("already seeded")
//   FRESH=1 npm run seed  # wipe all tables + uploads dir contents, then seed
//
// Creates 8 demo users (demo1@example.com … demo8@example.com, password
// "password123"), ~20 REAL playable ffmpeg-generated videos with thumbnails,
// plus consistent engagement rows (subscriptions, comments/replies, reactions,
// comment likes). Every denormalized counter is derived from the rows created
// here, so reads and rows always agree.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { config } from '../src/config.js';
import { prisma } from '../src/lib/prisma.js';
import { newId } from '../src/lib/ids.js';
import { avatarColorFor } from '../src/lib/serialize.js';
import { termsVersionInForce } from '../src/modules/account/terms-in-force.js';
import { ffmpegAvailable, generateThumbnail, probeDurationSec } from '../src/lib/ffmpeg.js';

const execFileAsync = promisify(execFile);
const FFMPEG_OPTS = { timeout: 120_000, maxBuffer: 1024 * 1024 };
const uploadRoot = path.resolve(config.UPLOAD_DIR); // ./uploads relative to backend/

// ---------------------------------------------------------------------------
// Deterministic PRNG so reseeding produces comparable data.
// ---------------------------------------------------------------------------
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20260718);
const randInt = (min: number, max: number): number => min + Math.floor(rand() * (max - min + 1));
const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)]!;
function shuffled<T>(arr: readonly T[]): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
// Log-uniform view counts: 50 … 500 000, skewed toward the low end like real platforms.
function randomViewCount(): number {
  const lo = Math.log(50);
  const hi = Math.log(500_000);
  return Math.round(Math.exp(lo + rand() * (hi - lo)));
}

// ---------------------------------------------------------------------------
// Demo content
// ---------------------------------------------------------------------------
interface UserSpec {
  handle: string;
  displayName: string;
  description: string;
}
const USERS: UserSpec[] = [
  {
    handle: 'techtalks',
    displayName: 'Tech Talks',
    description:
      'Honest, in-depth reviews of laptops, phones and desk gear. New videos every week — no sponsors deciding the verdicts.',
  },
  {
    handle: 'cookingwithsam',
    displayName: 'Cooking with Sam',
    description:
      'Home cooking that actually works on a weeknight. Recipes, technique deep-dives, and the occasional kitchen disaster.',
  },
  {
    handle: 'naturenarrator',
    displayName: 'Nature Narrator',
    description:
      'Slow television for fast lives. Wildlife stories, timelapses and field recordings from forests, coasts and city parks.',
  },
  {
    handle: 'pixelplays',
    displayName: 'Pixel Plays',
    description:
      'Challenge runs, speedrun history and ranking videos. If a game can be broken, we will find out how.',
  },
  {
    handle: 'dailyfitness',
    displayName: 'Daily Fitness',
    description:
      'Short, equipment-free routines and honest experiments in training. Certified coach, uncertified comedian.',
  },
  {
    handle: 'musicmakerslab',
    displayName: 'Music Makers Lab',
    description:
      'Beat-making, synth tinkering and sound design experiments. Everything sampled, nothing sacred.',
  },
  {
    handle: 'historyuncovered',
    displayName: 'History Uncovered',
    description:
      'The overlooked objects and decisions that quietly shaped the modern world. Sources in every description.',
  },
  {
    handle: 'diyworkshop',
    displayName: 'DIY Workshop',
    description:
      'Woodworking and home projects with hand tools first. Measure twice, upload once.',
  },
];

interface VideoSpec {
  ownerIdx: number;
  title: string;
  description: string;
  tags: string; // comma-separated, as typed into the upload form
  visibility: 'public' | 'unlisted' | 'private';
}
const VIDEOS: VideoSpec[] = [
  // techtalks
  {
    ownerIdx: 0,
    title: 'I Tested the New M4 MacBook Pro for 30 Days',
    description:
      'One month of real work on the M4 MacBook Pro: battery life under load, thermals, the notch, and whether the upgrade is worth it. Timestamps in the comments.',
    tags: 'tech,apple,macbook,review,laptop',
    visibility: 'public',
  },
  {
    ownerIdx: 0,
    title: 'Why Everyone Is Wrong About Mechanical Keyboards',
    description:
      'Switch types, dampening, and why the sound test you watched is lying to you. I measured actuation force on 12 boards so you do not have to.',
    tags: 'tech,keyboards,mechanical,review',
    visibility: 'public',
  },
  {
    ownerIdx: 0,
    title: 'My Dream Home Office Setup (2026 Edition)',
    description:
      'Every cable, arm, light and panel in the new studio, with links and what I would skip next time. Total cost breakdown at the end.',
    tags: 'tech,setup,productivity,desk',
    visibility: 'public',
  },
  {
    ownerIdx: 0,
    title: 'DRAFT — Unreleased Phone First Look (do not publish)',
    description: 'Embargoed until launch day. Internal cut, do not share the link.',
    tags: 'tech,phone,firstlook',
    visibility: 'private',
  },
  // cookingwithsam
  {
    ownerIdx: 1,
    title: 'Perfect Sourdough for Absolute Beginners',
    description:
      'No jargon, no 40-step schedule. One starter, one dough, one great loaf — plus the three mistakes that flatten most first bakes.',
    tags: 'cooking,bread,sourdough,baking,beginner',
    visibility: 'public',
  },
  {
    ownerIdx: 1,
    title: '15-Minute Weeknight Ramen That Beats Takeout',
    description:
      'A pantry tare, an instant-upgrade broth, and the egg timing chart. Faster than delivery and about a quarter of the price.',
    tags: 'cooking,ramen,quick,weeknight,noodles',
    visibility: 'public',
  },
  {
    ownerIdx: 1,
    title: 'I Cooked Every Pasta Shape So You Don’t Have To',
    description:
      'Forty-one shapes, four sauces, one very tired dishwasher. Which shapes actually hold sauce and which are marketing.',
    tags: 'cooking,pasta,italian,taste test',
    visibility: 'public',
  },
  // naturenarrator
  {
    ownerIdx: 2,
    title: 'The Secret Life of Urban Foxes',
    description:
      'Six months of night cameras in three cities. Where foxes den, what they actually eat, and the myth about them screaming at 3am — confirmed.',
    tags: 'nature,wildlife,foxes,urban,documentary',
    visibility: 'public',
  },
  {
    ownerIdx: 2,
    title: 'Four Seasons in One Forest — A Year-Long Timelapse',
    description:
      'The same hectare of beech forest photographed every day for a year, with field notes on what changed and when.',
    tags: 'nature,timelapse,forest,seasons',
    visibility: 'public',
  },
  {
    ownerIdx: 2,
    title: 'Patreon Preview: Owls of the Northern Forest',
    description:
      'Early cut for supporters — full episode lands on the channel next month. Please keep the link within the Patreon.',
    tags: 'nature,owls,preview,patreon',
    visibility: 'unlisted',
  },
  // pixelplays
  {
    ownerIdx: 3,
    title: 'Can You Beat This Game Without Jumping?',
    description:
      'The jump button is taped down. What follows is four hours of pain compressed into one video, including the ledge that almost ended the run.',
    tags: 'gaming,challenge run,no jump,playthrough',
    visibility: 'public',
  },
  {
    ownerIdx: 3,
    title: 'The Hidden Speedrun Tech Nobody Talks About',
    description:
      'Frame-perfect? No. History-changing? Absolutely. How one obscure menu buffer quietly rewrote three leaderboards.',
    tags: 'gaming,speedrun,tech,glitch',
    visibility: 'public',
  },
  {
    ownerIdx: 3,
    title: 'Ranking Every Boss From Worst to Best',
    description:
      'All 34 bosses, one tier list, zero mercy. Timestamped so you can skip straight to your favourite being disrespected.',
    tags: 'gaming,ranking,bosses,tier list',
    visibility: 'public',
  },
  // dailyfitness
  {
    ownerIdx: 4,
    title: '10-Minute Morning Mobility Routine (No Equipment)',
    description:
      'The exact routine I have done every morning for two years. Follow along in real time — no mat, no equipment, no excuses.',
    tags: 'fitness,mobility,morning,routine,stretching',
    visibility: 'public',
  },
  {
    ownerIdx: 4,
    title: 'I Trained Like an Olympian for a Week',
    description:
      'Double sessions, the diet, the naps. What broke first (spoiler: it was me) and the two habits I am actually keeping.',
    tags: 'fitness,training,olympics,experiment',
    visibility: 'public',
  },
  // musicmakerslab
  {
    ownerIdx: 5,
    title: 'Making a Beat From Kitchen Sounds Only',
    description:
      'Every drum, bass and melody in this track started as a pot, a kettle or a very cooperative fridge. Full sample pack linked below.',
    tags: 'music,beatmaking,sampling,production',
    visibility: 'public',
  },
  {
    ownerIdx: 5,
    title: 'Unreleased Track — Feedback Wanted',
    description:
      'Rough mix for the Discord crew. Tell me if the bridge drags — link stays unlisted until the master is done.',
    tags: 'music,unreleased,demo,feedback',
    visibility: 'unlisted',
  },
  // historyuncovered
  {
    ownerIdx: 6,
    title: 'The Shipping Container: An Accidental Revolution',
    description:
      'A steel box with no moving parts rearranged the world economy. Ports, unions, and why your sneakers cost what they cost.',
    tags: 'history,economics,shipping,containers',
    visibility: 'public',
  },
  {
    ownerIdx: 6,
    title: 'What Rome Got Right About Concrete',
    description:
      'Roman marine concrete has survived two millennia of surf; ours cracks in fifty years. The chemistry, the rediscovery, and what changes next.',
    tags: 'history,rome,concrete,engineering,science',
    visibility: 'public',
  },
  // diyworkshop
  {
    ownerIdx: 7,
    title: 'Build a Bookshelf With Hand Tools Only',
    description:
      'No power tools, no pocket screws — just saws, chisels and patience. Cut list and drawings in the description.',
    tags: 'diy,woodworking,hand tools,bookshelf,build',
    visibility: 'public',
  },
];

const COMMENT_POOL: string[] = [
  'This is exactly the video I needed today, thank you!',
  'The production quality on this channel keeps getting better.',
  'Came for the thumbnail, stayed for the whole thing.',
  'I tried this myself last weekend and it actually works.',
  'Underrated channel. The algorithm finally did something right.',
  'That middle section deserves its own video honestly.',
  'Watched twice and took notes the second time.',
  'Respectfully disagree with the conclusion, but great video.',
  'The editing on this one is so clean.',
  'Sent this to three friends already.',
  'I have been waiting for someone to cover this properly.',
  'This answered a question I have had for years.',
  'The pacing is perfect — no filler at all.',
  'More of this format please!',
  'I did not expect that twist at the end.',
  'Quality over quantity, and this channel proves it.',
  'Saving this to watch again later.',
  'Instantly subscribed after this one.',
];
const REPLY_POOL: string[] = [
  'Completely agree with this.',
  'Same here — worked first try.',
  'This comment deserves more likes.',
  'Was about to write exactly this.',
  'Thanks, that clarified it for me.',
  'Underrated comment right here.',
  'Came to the comments to say the same thing.',
  'This should be pinned honestly.',
];

// lavfi look per video (rotated), with a duration cap for the expensive sources.
interface SourceSpec {
  src: string;
  minDur: number;
  maxDur: number;
}
const CANDIDATE_SOURCES: SourceSpec[] = [
  { src: 'testsrc2=s=640x360', minDur: 10, maxDur: 25 },
  { src: 'gradients=s=640x360', minDur: 10, maxDur: 25 },
  { src: 'smptebars=s=640x360', minDur: 8, maxDur: 20 },
  { src: 'mandelbrot=s=640x360', minDur: 8, maxDur: 14 },
  { src: 'cellauto=s=640x360', minDur: 8, maxDur: 14 },
  { src: 'life=s=640x360', minDur: 8, maxDur: 14 },
];
const SINE_FREQS = [220, 262, 294, 330, 349, 392, 440, 494, 523, 587, 659, 698, 784, 880] as const;

// ---------------------------------------------------------------------------
// ffmpeg helpers
// ---------------------------------------------------------------------------
async function sourceSupported(src: string): Promise<boolean> {
  try {
    await execFileAsync(
      'ffmpeg',
      ['-v', 'error', '-nostdin', '-f', 'lavfi', '-t', '0.4', '-i', src, '-f', 'null', '-'],
      FFMPEG_OPTS,
    );
    return true;
  } catch {
    return false;
  }
}

interface RenderedFile {
  fileKey: string;
  thumbKey: string | null;
  durationSec: number;
  fileSize: number;
}

async function renderVideoFile(source: string, freq: number, durSec: number): Promise<RenderedFile> {
  const uuid = randomUUID();
  const fileKey = `videos/${uuid}.mp4`;
  const thumbKey = `thumbs/${uuid}.jpg`;
  const fileAbs = path.join(uploadRoot, fileKey);
  const thumbAbs = path.join(uploadRoot, thumbKey);
  await execFileAsync(
    'ffmpeg',
    [
      '-y', '-nostdin', '-v', 'error',
      '-f', 'lavfi', '-t', String(durSec), '-i', source,
      '-f', 'lavfi', '-t', String(durSec), '-i', `sine=frequency=${freq}:sample_rate=44100`,
      '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '96k',
      '-movflags', '+faststart',
      fileAbs,
    ],
    FFMPEG_OPTS,
  );
  const thumbOk = await generateThumbnail(fileAbs, thumbAbs, 1);
  const probed = await probeDurationSec(fileAbs);
  const fileSize = (await stat(fileAbs)).size;
  return {
    fileKey,
    thumbKey: thumbOk ? thumbKey : null,
    durationSec: probed > 0 ? probed : durSec,
    fileSize,
  };
}

// ---------------------------------------------------------------------------
// FRESH=1 wipe (children before parents; uploads dir contents too)
// ---------------------------------------------------------------------------
async function wipeEverything(): Promise<void> {
  console.log('FRESH=1 — wiping all tables and uploads dir contents…');
  await prisma.commentLike.deleteMany();
  await prisma.comment.deleteMany({ where: { parentId: { not: null } } }); // replies first
  await prisma.comment.deleteMany();
  await prisma.videoReaction.deleteMany();
  await prisma.videoView.deleteMany();
  await prisma.watchHistory.deleteMany();
  await prisma.subscription.deleteMany();
  await prisma.refreshToken.deleteMany();
  await prisma.video.deleteMany();
  await prisma.user.deleteMany();
  try {
    for (const entry of await readdir(uploadRoot)) {
      await rm(path.join(uploadRoot, entry), { recursive: true, force: true });
    }
  } catch {
    // uploads dir does not exist yet — nothing to wipe
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main(): Promise<void> {
  const startedAt = Date.now();

  if (process.env.FRESH === '1') {
    await wipeEverything();
  } else if ((await prisma.user.count()) > 0) {
    console.log('already seeded');
    return;
  }

  if (!(await ffmpegAvailable())) {
    console.error(
      'FATAL: ffmpeg/ffprobe not found on PATH. The seed generates real video files and cannot continue.\n' +
        'Install ffmpeg (e.g. `brew install ffmpeg` or `apt install ffmpeg`) and re-run `npm run seed`.',
    );
    process.exitCode = 1;
    return;
  }

  await mkdir(path.join(uploadRoot, 'videos'), { recursive: true });
  await mkdir(path.join(uploadRoot, 'thumbs'), { recursive: true });

  // Probe each lavfi source once and adapt: unsupported sources are dropped.
  const sources: SourceSpec[] = [];
  for (const cand of CANDIDATE_SOURCES) {
    if (await sourceSupported(cand.src)) sources.push(cand);
    else console.warn(`lavfi source unsupported on this ffmpeg build, skipping: ${cand.src}`);
  }
  if (sources.length === 0) {
    console.error('FATAL: no supported lavfi test sources found in this ffmpeg build.');
    process.exitCode = 1;
    return;
  }

  // ---- Users ---------------------------------------------------------------
  const now = Date.now();
  const DAY = 24 * 3600 * 1000;
  const passwordHash = await bcrypt.hash('password123', config.BCRYPT_ROUNDS);
  const users = USERS.map((u, i) => ({
    id: newId(),
    email: `demo${i + 1}@example.com`,
    passwordHash,
    handle: u.handle,
    displayName: u.displayName,
    description: u.description,
    avatarColor: avatarColorFor(u.handle),
    accountType: 'researcher' as const,
    subscriberCount: 0, // set below from actual subscription rows
    createdAt: new Date(now - (560 + randInt(0, 90)) * DAY),
  })).map((user) => ({
    ...user,
    emailVerifiedAt: user.createdAt, // demo addresses count as confirmed
    // Demo accounts accepted the Terms of Use in force (with this server's optional services).
    termsVersion: termsVersionInForce(),
    termsAcceptedAt: user.createdAt,
  }));

  // ---- Subscriptions (each user follows 2–5 others) ------------------------
  const subscriptions: { subscriberId: string; channelId: string; createdAt: Date }[] = [];
  const subscriberCount: number[] = USERS.map(() => 0);
  users.forEach((subscriber, i) => {
    const channels = shuffled(users.filter((_, j) => j !== i)).slice(0, randInt(2, 5));
    for (const channel of channels) {
      subscriptions.push({
        subscriberId: subscriber.id,
        channelId: channel.id,
        createdAt: new Date(now - randInt(10, 500) * DAY),
      });
      subscriberCount[users.indexOf(channel)]!++;
    }
  });
  users.forEach((u, i) => (u.subscriberCount = subscriberCount[i]!));

  // ---- Video files (ffmpeg, batches of 4) ----------------------------------
  console.log(`Generating ${VIDEOS.length} videos with ffmpeg (${sources.length} lavfi looks)…`);
  const renderPlans = VIDEOS.map((_, i) => {
    const src = sources[i % sources.length]!;
    return { src: src.src, freq: SINE_FREQS[i % SINE_FREQS.length]!, dur: randInt(src.minDur, src.maxDur) };
  });
  const rendered: RenderedFile[] = new Array(VIDEOS.length);
  for (let i = 0; i < renderPlans.length; i += 4) {
    const batch = renderPlans.slice(i, i + 4);
    const results = await Promise.all(batch.map((p) => renderVideoFile(p.src, p.freq, p.dur)));
    results.forEach((r, j) => (rendered[i + j] = r));
    console.log(`  rendered ${Math.min(i + 4, renderPlans.length)}/${renderPlans.length}`);
  }

  // publishedAt: stratified over the past ~18 months, shuffled across videos.
  const daySlots = shuffled(VIDEOS.map((_, i) => 5 + i * 26 + randInt(0, 20)));

  const videos = VIDEOS.map((spec, i) => {
    const r = rendered[i]!;
    return {
      id: newId(),
      ownerId: users[spec.ownerIdx]!.id,
      title: spec.title,
      description: spec.description,
      // Normalized like the upload route: trimmed, lowercase, unique.
      tags: Array.from(new Set(spec.tags.split(',').map((tag) => tag.trim().toLowerCase()).filter(Boolean))),
      visibility: spec.visibility,
      filePath: r.fileKey,
      thumbPath: r.thumbKey,
      mimeType: 'video/mp4',
      fileSize: r.fileSize,
      durationSec: r.durationSec,
      viewCount: randomViewCount(),
      likeCount: 0, // set below from reaction rows
      dislikeCount: 0,
      commentCount: 0, // set below from comment rows
      publishedAt: new Date(now - daySlots[i]! * DAY - randInt(0, 23) * 3600 * 1000),
      createdAt: new Date(now - daySlots[i]! * DAY - randInt(0, 23) * 3600 * 1000),
    };
  });

  // ---- Comments & replies --------------------------------------------------
  type CommentRow = {
    id: string;
    videoId: string;
    authorId: string;
    parentId: string | null;
    text: string;
    likeCount: number;
    replyCount: number;
    edited: boolean;
    createdAt: Date;
  };
  const topLevel: CommentRow[] = [];
  const replies: CommentRow[] = [];

  for (const video of videos) {
    if (video.visibility === 'private') continue;
    const commentTexts = shuffled(COMMENT_POOL).slice(0, randInt(3, 8));
    for (const text of commentTexts) {
      const createdAt = new Date(
        video.publishedAt.getTime() + rand() * (now - video.publishedAt.getTime()),
      );
      const parent: CommentRow = {
        id: newId(),
        videoId: video.id,
        authorId: pick(users).id,
        parentId: null,
        text,
        likeCount: 0,
        replyCount: 0,
        edited: rand() < 0.06,
        createdAt,
      };
      topLevel.push(parent);
      if (rand() < 0.35) {
        const replyTexts = shuffled(REPLY_POOL).slice(0, randInt(1, 3));
        for (const replyText of replyTexts) {
          const replyAt = new Date(
            Math.min(now, parent.createdAt.getTime() + randInt(1, 72) * 3600 * 1000),
          );
          replies.push({
            id: newId(),
            videoId: video.id,
            authorId: pick(users).id,
            parentId: parent.id,
            text: replyText,
            likeCount: 0,
            replyCount: 0,
            edited: false,
            createdAt: replyAt,
          });
          parent.replyCount++;
        }
      }
    }
    video.commentCount = topLevel.filter((c) => c.videoId === video.id).length +
      replies.filter((c) => c.videoId === video.id).length;
  }
  const allComments = [...topLevel, ...replies];

  // ---- Comment likes (distinct users; likeCount = row count) ---------------
  const commentLikes: { userId: string; commentId: string; createdAt: Date }[] = [];
  for (const comment of allComments) {
    const n = rand() < 0.55 ? randInt(1, 5) : 0;
    for (const liker of shuffled(users).slice(0, n)) {
      commentLikes.push({
        userId: liker.id,
        commentId: comment.id,
        createdAt: new Date(Math.min(now, comment.createdAt.getTime() + randInt(1, 96) * 3600 * 1000)),
      });
      comment.likeCount++;
    }
  }

  // ---- Video reactions (like/dislikeCount = row counts) --------------------
  const reactions: { userId: string; videoId: string; type: 'like' | 'dislike'; createdAt: Date }[] = [];
  for (const video of videos) {
    if (video.visibility === 'private') continue;
    for (const user of users) {
      if (rand() >= 0.55) continue;
      const type = rand() < 0.85 ? 'like' as const : 'dislike' as const;
      reactions.push({
        userId: user.id,
        videoId: video.id,
        type,
        createdAt: new Date(video.publishedAt.getTime() + rand() * (now - video.publishedAt.getTime())),
      });
      if (type === 'like') video.likeCount++;
      else video.dislikeCount++;
    }
  }

  // ---- Insert (parents before children) ------------------------------------
  // storageUsedBytes = the bytes of each owner's videos, as an upload would
  // have accounted them (the platform-wide media cap sums this column).
  const storageByOwner = new Map<string, bigint>();
  for (const video of videos) {
    storageByOwner.set(video.ownerId, (storageByOwner.get(video.ownerId) ?? 0n) + BigInt(video.fileSize));
  }
  await prisma.user.createMany({
    data: users.map((user) => ({ ...user, storageUsedBytes: storageByOwner.get(user.id) ?? 0n })),
  });
  await prisma.video.createMany({ data: videos });
  await prisma.comment.createMany({ data: topLevel });
  await prisma.comment.createMany({ data: replies });
  await prisma.commentLike.createMany({ data: commentLikes });
  await prisma.videoReaction.createMany({ data: reactions });
  await prisma.subscription.createMany({ data: subscriptions });

  // ---- Summary -------------------------------------------------------------
  const handleById = new Map(users.map((u) => [u.id, u.handle]));
  console.log('\nSeed complete in %ds.\n', ((Date.now() - startedAt) / 1000).toFixed(1));
  console.table(
    videos.map((v) => ({
      title: v.title.length > 40 ? v.title.slice(0, 37) + '…' : v.title,
      channel: handleById.get(v.ownerId),
      visibility: v.visibility,
      sec: Math.round(v.durationSec),
      views: v.viewCount,
      likes: v.likeCount,
      dislikes: v.dislikeCount,
      comments: v.commentCount,
    })),
  );
  console.table([
    {
      users: users.length,
      videos: videos.length,
      comments: topLevel.length,
      replies: replies.length,
      commentLikes: commentLikes.length,
      reactions: reactions.length,
      subscriptions: subscriptions.length,
    },
  ]);
  console.log('Demo logins: demo1@example.com … demo%d@example.com — password "password123"', users.length);
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());

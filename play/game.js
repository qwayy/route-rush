'use strict';

// Release build of the Android app (the signed Google Play build): no debug
// tools, no test labels, no placeholder store. Debug builds and the web keep them.
const RELEASE_BUILD = !!(window.RRNative && RRNative.isRelease && RRNative.isRelease());
// The store named in purchase messages (Apple rejects iPhone apps that mention Google Play).
const STORE_NAME = window.Capacitor && Capacitor.getPlatform && Capacitor.getPlatform() === 'ios' ? 'the App Store' : 'Google Play';

// =====================================================================
//  ROUTE RUSH — prototype
//
//  Sections:
//    1. CONFIG          every tuning number lives here
//   1b. THEMES          Kansas City neighborhoods (one per day) + HOUSE_STYLES
//    2. LAYOUT / COLORS street geometry + placeholder palette
//    3. SETUP           canvas scaling, storage, small helpers
//    4. GAME STATE      new game / days / crash / lives
//    5. INPUT           pointer (touch + mouse) and keyboard
//    6. SPAWNING        the street, props, obstacles, bonus course
//    7. UPDATE          per-frame simulation, papers and scoring
//    8. RENDER          all drawing (swap shapes for sprites here)
//    9. UI              overlay screens, day summary, share
//   10. LOOP
//
//  Coordinates: the world is a long vertical strip. `x` is across the
//  street (0..gameWidth), `z` is distance along the route. The bike sits
//  at z = game.dist; things with bigger z are further ahead (higher on
//  screen). sy(z) converts a world z to a screen y. "lx" is an x measured
//  as if on the LEFT side (right-side things are mirrored with sideX).
//
//  A run is endless weeks (Monday..Sunday, then WEEK 2, 3...) on the same
//  street. Each day: route (25-60 houses, see DIFFICULTY) -> bonus course -> summary. Papers
//  are unlimited; the only way to lose is crashing (CONFIG.lives).
// =====================================================================


// ---------------------------------------------------------------------
// 1. CONFIG
// ---------------------------------------------------------------------
const CONFIG = {
  // View
  gameWidth: 400,            // logical width; height adapts to the screen
  minGameHeight: 560,
  maxGameHeight: 900,
  bikeScreenY: 0.72,         // bike's vertical position (fraction of height)
  fullscreenOnTouch: true,   // request fullscreen when a phone player starts

  // Look: pixel art + fake 3D
  typeSpeed: 38,
  tutorialSpeed: 0.6,        // first-time tutorial ride, x the normal Monday speed
  unlockPopTime: 3,          // seconds a "new rider" pop-up stays up             // cutscene typewriter, characters per second
  pixelSize: 2,              // logical units per art pixel; must divide gameWidth (2 = crisp, 4 = chunky)
  heightY: 0.75,             // how far up the screen one unit of height draws
  perspX: 0.0026,            // how much tall things lean away from the centre line

  // Speed (world units / second). Per-day speeds live in DIFFICULTY below.
  housesPerLevel: 8,         // a "FASTER!" every this many houses passed (both sides count)
  maxSpeed: 400,             // hard cap: later difficulty comes from obstacles, not speed
  speedEase: 1.5,            // how quickly speed eases toward its target

  // ---- DIFFICULTY: day length + how hard it gets. Tune it all here. ----
  // days[0..6] = Monday..Sunday of WEEK 1. Every later week adds `perWeek`
  // (capped by `max`). Speed eases from `speed` to `topSpeed` across the
  // day's houses. `obstacleGap` = SECONDS between obstacles at the start of
  // the day (time-based, so it stays fair at any speed); it tightens a bit at
  // every FASTER! and is multiplied by perWeek.obstacleGap each week.
  DIFFICULTY: {
    days: [
      { houses: 25, subShare: 0.32, speed: 200, topSpeed: 240, obstacleGap: 3.0 },    // MON Waldo (easy)
      { houses: 28, subShare: 0.34, speed: 212, topSpeed: 256, obstacleGap: 2.6 },    // TUE Brookside
      { houses: 31, subShare: 0.35, speed: 224, topSpeed: 272, obstacleGap: 2.3 },    // WED Plaza
      { houses: 34, subShare: 0.36, speed: 236, topSpeed: 288, obstacleGap: 2.05 },   // THU Westport
      { houses: 37, subShare: 0.37, speed: 246, topSpeed: 302, obstacleGap: 1.85 },   // FRI 18th & Vine
      { houses: 40, subShare: 0.38, speed: 256, topSpeed: 316, obstacleGap: 1.65 },   // SAT River Market
      { houses: 44, subShare: 0.38, speed: 266, topSpeed: 330, obstacleGap: 1.5 },    // SUN Game Day
    ],
    perWeek: {
      houses: 3,             // + houses per day each week
      speed: 12, topSpeed: 12,
      obstacleGap: 0.9,      // x obstacle gap each week (busier)
      patternChance: 0.15,   // + chance that a spawn is a combo of two hazards (from week 2)
      powerEvery: 1.08,      // x time between power-ups each week (a bit rarer)
      bonusSeconds: 1.5,     // + bonus course length
      bonusTargets: 0.5,     // + targets per target group
    },
    max: { houses: 60, speed: 330, topSpeed: 400, patternChance: 0.5, powerEvery: 1.5, bonusSeconds: 20, bonusTargets: 5 },
    minObstacleGap: 0.7,       // seconds: obstacles never come closer together than this
    obstacleGapPerLevel: 0.96, // within a day: x gap at every FASTER!
    bonus: { seconds: 12, targetsPerGroup: 3 },   // week 1 bonus course
    // Week 1 introduces hazards one day at a time (day index, 0 = Monday).
    // "NEW: ..." shows the first time each one appears. From week 2 on, all are in play.
    unlockDay: { pothole: 0, car: 0, dog: 1, cone: 2, jogger: 2, traffic: 2, median: 2, pullout: 3, skater: 4, streetcar: 5, fan: 6 },
    introWeight: 3,            // a hazard's weight on the day it's introduced (so you meet it)
    // Sundays and every later week: these join each neighborhood's own hazard mix.
    extraHazards: { pothole: 1, car: 1, dog: 1, cone: 1, jogger: 0.6, pullout: 1, skater: 0.6 },
    // Week 2+: combos (two hazards close together, usually on opposite sides).
    patterns: [['dog', 'pullout'], ['pothole', 'car'], ['cone', 'dog'], ['car', 'skater'], ['jogger', 'dog'], ['pullout', 'cone'], ['pothole', 'pothole'], ['fan', 'car'], ['traffic', 'pothole']],
    patternGap: [0.55, 0.8],   // seconds between the two hazards of a combo (week 2)...
    patternGapPerWeek: 0.95,   // ...x this each later week (tighter)
    patternGapMin: 0.4,
    // Fairness: every spawn is checked so a bike steering this fast (well under
    // the real tilt / key speed) can always reach an open gap. If not, it's dropped.
    fairSteerSpeed: 220,
  },

  // Steering. Phones: tilt left/right (falls back to drag). Desktop: arrows.
  // Tilt is measured as the phone's sideways LEAN (from the gravity direction),
  // which reads about cos(pitch) of the old side-tilt angle. Tuned to feel the
  // same as before at a typical ~40 degree hold (old values: 13 and 2).
  tiltFullAngle: 10,         // degrees of lean for full steering (at sensitivity 5)
  tiltDeadZone: 1.5,         // degrees around "level" that keep the bike straight
  tiltCurve: 1.6,            // >1: small tilts steer gently, bigger tilts steer hard
  tiltMaxSteer: 380,         // sideways speed at full tilt
  tiltSensDefault: 5,        // sensitivity slider 1..10 (start screen + pause menu, saved)
  tiltSensStep: 1.12,        // each slider step shrinks/grows the full-tilt angle by this factor
  tiltSmoothing: 12,         // filters sensor jitter (higher = snappier, lower = smoother)
  tiltFastAngle: 4,          // bigger moves than this (degrees) are followed up to 3x faster: smooth but no lag
  tiltCalTime: 0.5,          // seconds of readings averaged to find "level" (tap skips)
  tiltCalWait: 1.5,          // give up waiting for a silent sensor after this long
  tiltAutoTrim: 2.5,         // automatic calibration keeps a hold this close to level as "straight" (a crooked grip); further = true level
  tiltHintAngle: 12,         // held further off level than this at the start: "hold your phone level" hint
  tiltMaxNeutral: 35,        // RECENTER TILT: a "level" leaned further than this is clamped (with a hint)
  maxLean: 0.3,              // bike lean (radians) at full sideways speed
  leanPerSpeed: 0.0022,      // lean per unit of sideways speed
  dragSensitivity: 1.15,     // logical units moved per logical unit dragged
  steerSmoothing: 14,        // higher = bike snaps to finger faster
  keySteerSpeed: 300,        // arrow-key steering speed

  // Tap vs drag detection
  tapMaxMove: 10,            // CSS px a finger may wander and still be a tap
  tapMaxTime: 200,           // ms a tap may last

  // Throwing: papers fly straight out sideways, perpendicular to the street.
  // Throw when the target is beside you. Timing is everything.
  throwSpeed: 460,           // sideways speed
  paperCarry: 0,             // fraction of the bike's forward speed a paper keeps (0 = dead straight)
  throwHeight: 12,           // height papers fly at
  throwCooldown: 0.25,       // seconds between throws (papers are unlimited)
  throwBuffer: 0.1,          // a tap this close to the end of the cooldown still throws (right after it)
  paperMinLx: -20,           // a paper that hits nothing flies until it's off the screen edge
  paperStep: 4,              // papers move at most this far between hit checks (no skipped hits)

  // The street and days (how many houses / subscribers: DIFFICULTY)
  routeLeadIn: 260,          // empty road before the first house
  houseLenMin: 130,
  houseLenMax: 170,
  houseInterval: 1.2,        // seconds between houses on each side, at any speed
  houseIntervalJitter: 0.08, // +-8% so the rhythm isn't robotic
  yardMin: 60,               // never less side yard than this between houses
  drivewayChance: 0.5,
  sideFenceChance: 0.35,
  propChance: 0.55,          // chance of a trash can at a house (plus maybe a fence / lawn ornament)
  // Hit areas. Triple-tap the score (or press H) to see them.
  // Subscriber houses: mailbox > porch > window > rest of the property.
  mailboxHitHalf: 8,         // mailbox, along the street (drawn mailbox is +-6, so near hits count)
  mailboxHitHalfX: 6,        // mailbox, across the street (drawn mailbox is +-4)
  porchHitHalf: 26,          // door + porch + front steps: generous, fair at full speed
  paperHalf: 4,              // a paper's own half-length; touching the porch zone counts
  windowGap: 4,              // windows start this far beyond the porch zone, so they never overlap
  propertyMargin: 30,        // a property reaches this far into each side yard (never past halfway)
  propertyLandLx: 90,        // a paper over a subscriber's lawn lands (and counts) at this line
  debugTrailLife: 2.5,       // seconds a paper's path stays on the debug overlay
  introTime: 2.6,            // "MONDAY · 8 SUBSCRIBERS" banner
  bannerTime: 2.4,
  outroTime: 1.4,            // ride-out after the bonus before the summary

  // Scoring
  pointsPorch: 300,          // subscriber porch / door / steps
  pointsMailbox: 700,        // subscriber mailbox
  pointsProperty: 100,       // subscriber lawn / walkway / driveway / house front
  pointsVandalWindow: 300,   // non-subscriber window
  pointsProp: 300,           // trash can / fence / lawn ornament at a non-subscriber
  pointsBonusTarget: 300,
  pointsBonusClear: 1000,
  perfectMultiplier: 2,      // perfect day multiplies the day's route points

  // Lives: crashing is the only way to lose. 1 = one crash ends the run
  // (no hearts in the HUD); more than 1 respawns you with a short blink.
  lives: 1,
  respawnInvuln: 2,          // seconds of blinking invulnerability after a crash
  respawnClear: 420,         // obstacles this close are removed on respawn

  // Bonus course
  bonusGap: 380,             // road between the last house and the start line
  bonusWeights: { jump: 2, targets: 2, slalom: 1 },
  targetHalf: 10,            // target hit half-length along the street (before BONUS_TARGET_HITBOX_SCALE)
  WINDOW_HITBOX_SCALE: 1.6,  // non-subscriber windows: hit area this much longer than the drawn window
  BONUS_TARGET_HITBOX_SCALE: 1.7,   // bonus targets: hit area this much bigger than the drawn target
  targetLx: 120,             // bonus targets stand at the sidewalk edge, first thing a paper reaches
  targetMinGap: 0.8,         // seconds between bonus targets on the same side (at bonus speed)
  targetAssist: 26,          // bonus course: a paper passing this close to a target curves into it
  targetSafeRadius: 18,      // decorations keep this clear of mailboxes, porches, bonus targets and ramps
  markerMinY: 90,            // subscriber markers never sit higher than this (just below the HUD bar)
  markerLookAhead: 320,      // markers show up this far before their house scrolls on screen
  jumpTime: 0.85,
  jumpHeight: 34,

  // Obstacles
  graceTime: 10,             // Monday: seconds with no obstacles (hint is shown)
  obstacleGapFloor: 130,     // world distance: obstacles never get closer than this (spacing itself: DIFFICULTY)
  dogSpeedMin: 110,
  dogSpeedMax: 145,
  dogRunLeadMin: 0.6,        // seconds before the bike arrives that a dog bolts
  dogRunLeadMax: 1.0,
  pulloutLead: 1.5,          // seconds before you arrive that a car backs out of its driveway...
  pulloutWarn: 2.6,          // ...after flashing a "!" from this far out
  pulloutSpeed: 70,          // how fast it backs out (it stops in the curb lane, never in the middle)
  skaterSpeed: 80,           // skater rolls forward (slower than you)
  skaterWeave: 28,
  skaterWeaveFreq: 1.8,
  bikeHalfW: 8,
  bikeHalfL: 15,
  hitForgiveness: 0.8,       // <1 shrinks hitboxes so near-misses feel fair

  // Juice
  shakeCrash: 14,
  shakeWindow: 6,
  shakeMailbox: 3,
  shakeDecay: 40,
  particleCount: 14,
  popLife: 1.0,
  crashDelay: 0.9,           // crash animation before respawn / game over
  restartLock: 0.35,         // ignore taps this long after an overlay appears

  spawnMargin: 220,          // spawn this far above the top of the screen

  // Kansas City extras (per-day colors/props/obstacle mixes live in THEMES)
  joggerSpeed: 70,           // joggers run toward you
  trafficLookAhead: 1.4,     // seconds ahead a moving car checks its lane for something to stop for
  trafficGap: 14,            // gap a moving car keeps behind whatever is ahead of it
  trafficBrake: 700,         // how hard it brakes / speeds back up / slides into the next lane
  trafficAccel: 120,
  trafficLaneSpeed: 70,
  trafficSpeedMin: 90,       // Plaza boulevard traffic drives ahead of you, slower than you
  trafficSpeedMax: 140,
  streetcarLead: 1.9,        // seconds before you arrive that the streetcar starts across
  streetcarWarn: 1.2,        // bell + flashing lights this much earlier
  streetcarClear: 95,        // its centre is this far past the middle when you arrive
  smokeDrift: 55,            // sideways speed of BBQ smoke
  smokeFollow: 0.55,         // smoke drifts up the road at this fraction of your speed (lingers)
  smokeLife: 4.5,
  smokeMax: 2,

  // Sound: every effect is generated in code (see 9b. SOUND). Players set the
  // volume, SFX on/off and music (your song / 8-bit / off) on the start and
  // pause screens; their choices are saved.
  masterVolume: 0.8,         // starting master volume (the slider saves the player's choice)
  sfxVolume: 0.9,
  musicVolume: 0.45,         // music sits under the effects
  musicDuck: 0.25,           // music level for a moment after a crash
  pedalVolume: 0.35,         // pedal ticks + whir (kept quiet)
  pedalStroke: 44,           // distance ridden per pedal tick
  pitchJitter: 0.07,         // +-7% random pitch on repeated sounds
  comboMaxSteps: 12,
  maxParticles: 160,         // particle cap (none at all in low quality)
  maxGroundPapers: 50,       // papers lying around
  maxPops: 12,               // pop-up texts at once
  maxVoices: 14,             // simultaneous sound effects
  autoLowFps: 45,            // Graphics AUTO: below this fps...
  autoLowAfter: 3,           // ...for this many seconds of riding -> low quality
  // Combo: deliveries in a row raise a points multiplier (everyone); a miss
  // or a broken subscriber window resets it.
  comboStep: 5,              // deliveries in a row per multiplier step
  comboBonus: 0.1,           // multiplier added per step
  comboMax: 1.5,             // multiplier cap

  // Coins: earned on the route, spent on cosmetics in the shop.
  coinsProperty: 1,          // a delivery anywhere on the lot
  coinsPorch: 2,
  coinsMailbox: 5,
  coinsPerfectDay: 25,
  coinsBonusFinish: 10,      // reaching the end of the bonus course
  trailRate: 28,             // trail particles per second (shop trails)
  paintCycleTime: 2.5,       // seconds between looks on the CHAMELEON paint
  shopPrices: {              // coins; RARE items cost more
    outfit1: 300, outfit2: 500, outfitRare: 1500,
    'bike:red': 100, 'bike:kcblue': 200, 'bike:neon': 300, 'bike:mint': 400, 'bike:pink': 500, 'bike:bmx': 700, 'bike:chrome': 1200, 'bike:gold': 2000,
    'bike:flames': 5000, 'bike:galaxy': 10000, 'bike:lightning': 20000, 'bike:diamond': 35000, 'bike:rainbow': 50000,   // LEGENDARY
    'bike:chameleon': 100000,   // ULTIMATE
    'paper:comic': 300, 'paper:pizza': 600, 'paper:glow': 1200, 'paper:gold': 2000,
    'trail:smoke': 250, 'trail:leaves': 400, 'trail:confetti': 700, 'trail:sparkles': 1500,
  },
  spinPrizes: [              // daily spin wheel (w = weight)
    { coins: 50, w: 3 }, { coins: 100, w: 3 }, { coins: 250, w: 2 }, { cosmetic: true, w: 1.2 },
    { coins: 150, w: 2.5 }, { coins: 500, w: 1 }, { coins: 100, w: 3 }, { coins: 1000, w: 0.4 },
  ],
  spinItemMaxPrice: 800,     // a cosmetic prize is something up to this price
  spinFallbackCoins: 500,    // ...or this many coins if you already own all of those

  // Ads + purchases: all through monetization.js. Test mode shows labeled placeholder overlays.
  MONETIZATION_TEST_MODE: !RELEASE_BUILD,   // release: no placeholder store (real purchases come later)
  rewardedAdSeconds: 3,
  interstitialEvery: 3,      // at most one interstitial per this many game overs
  interstitialFreeRuns: 3,   // never during the player's first runs
  continueInvuln: 2,         // KEEP RIDING: seconds of blinking after resuming

  // Player visibility
  PLAYER_SCALE: 1.15,        // bike + rider drawn this much bigger than the art (hitbox scales with it)
  playerHighlight: 0.22,     // strength of the light pool under the bike

  // Bike models (perks). Unlocked by challenges only, never sold.
  bmxHopTime: 0.42,          // BMX: little hop over potholes / cones...
  bmxHopHeight: 16,
  bmxHopLead: 0.12,          // ...starting this many seconds before reaching them
  cruiserSteer: 0.75,        // Cruiser: bike follows the steering a little more gently
  cruiserLean: 0.5,          //   and leans / wobbles half as much
  cruiserTiltSmooth: 0.55,   //   with extra filtering of tilt jitter
  roadBikePoints: 1.15,      // Road Bike: +15% points
  roadBikeSpeed: 1.06,       //   and a slightly faster top speed
  eBikeBoost: 1.25,          // E-Bike: speed boost...
  eBikeStartTime: 3,         //   ...and invincibility for this long at the start of each day
  fatTireRange: 36,          // Fat Tire: can ride this far past the curb onto sidewalk / lawn
  unlockPerfectDays: 5,      // Cruiser unlock
  unlockMailboxes: 50,       // Fat Tire unlock

  // Road power-ups
  powerEvery: [20, 30],      // seconds between power-ups on the route (week 1; DIFFICULTY makes them rarer later)
  powerWeights: { shield: 1, magnet: 1, double: 1, slowmo: 1, storm: 1 },
  powerTime: { magnet: 8, double: 10, slowmo: 5, storm: 6 },
  powerPickupR: 18,          // pickup reach around the bike
  slowmoScale: 0.6,          // Slow-Mo: the world runs at this speed
  magnetRange: 170,          // Magnet: pulls toward a subscriber mailbox this far up/down the street
  magnetMaxVz: 420,

  // Rider skills: each rider has one passive skill (see RIDERS).
  sureShotMailbox: 1.4,      // Sure Shot: mailbox hit area x this
  quickArmCooldown: 0.6,     // Quick Arm: throw cooldown x this
  quickArmPaperSpeed: 0.9,   // Quick Arm: papers fly x this fast
  secondWindPerDay: 1,       // Second Wind: crashes shrugged off per day
  secondWindInvuln: 2,       // Second Wind: seconds of blinking after a save
  secondWindWobble: 0.8,     // Second Wind: seconds the bike wobbles after a save
  comboKingStep: 3,          // Combo King: deliveries per multiplier step
  comboKingMax: 2,           // Combo King: multiplier cap
  comboKingForgive: 1,       // Combo King: misses a streak survives (refills every step)
  smoothSteer: 1.6,          // Smooth Rider: bike follows the steering this much faster
  smoothSensitivity: 1.25,   // Smooth Rider: tilt / drag / arrow steering x this
  hustlerBonus: 1.5,         // Hustler: bonus course points x this
  luckyMisses: 1,            // Lucky Charm: missed subscribers a Perfect Day forgives
  unlockScore: 50000,        // one-run score that unlocks a rider         // the delivery blip climbs up to this many semitones
  honkLead: 0.9,             // a parked car honks this many seconds before you reach it (if you're close)
  defaultMusic: 'song',      // 'song' (musicFile), 'chip' (generated 8-bit) or 'off'
  musicFile: 'music/shit-talking.mp3',
};

// Player hitbox matches the drawn size.
const PLAYER = { hw: CONFIG.bikeHalfW * CONFIG.PLAYER_SCALE, hl: CONFIG.bikeHalfL * CONFIG.PLAYER_SCALE };
const BEST_KEY = 'routeRush.best';
const TILT_KEY = 'routeRush.tiltSensitivity';
const DAY_NAMES = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];


// ---------------------------------------------------------------------
// 1b. KANSAS CITY THEMES
// One entry per day (Monday..Sunday). `bonus` themes that day's bonus
// course (what you jump, what the targets are, who lines the street).
// The street layout and subscribers
// carry over between days; each day re-skins every house slot in that
// neighborhood's styles. Weights are relative ({ a: 3, b: 1 } = 3:1).
// ---------------------------------------------------------------------
const BASE_GROUND = {
  grass: '#5d9e4a', grassStripe: '#56953f', grassLight: '#79b85a', grassDark: '#4b8a3b',
  sidewalk: '#cfcabe', sidewalkJoint: '#b6b0a2', curb: '#ece8de',
  street: '#3b3f47', streetDark: '#32353c', streetLight: '#4a4e57', laneLine: '#f2c94c',
};
const FALL_LEAVES = ['#e07a2e', '#c9452f', '#e8b33a', '#a5502a'];

const THEMES = [
  {
    name: 'WALDO',                                        // Monday: quiet bungalows, easiest
    houses: { bungalow: 6, shirtwaist: 3, tudor: 1 },
    ground: { ...BASE_GROUND },
    trees: { green: 5, orange: 1, gold: 1 },              // canopy colors (see LEAF_PALETTES)
    leaves: 0.08, leafColors: FALL_LEAVES,                // fallen leaves on lawns (0..1)
    decor: { tree: 6, bush: 3, fountain: 1, smoker: 2 },  // what fills the gaps between houses
    retainingWalls: 0.3, flags: 0, murals: 0, muralColors: [],
    obstacles: { dog: 3, pothole: 3, cone: 2, car: 1, skater: 1, pullout: 2 },
    smoke: 0.1,                                           // BBQ smoke puffs per smoker per second
    streetcars: 0,
    bonus: { jumps: { cones: 2, car: 1, fountain: 1 }, targets: { mailboxes: 3, newsstand: 1, smoker: 2 }, sideline: 'joggers', sidelineGap: 70, murals: 0 },
    music: { bpm: 118, root: 60, scale: 'major', prog: [0, 4, 5, 3], swing: 0, seed: 11 },   // 8-bit track: key, scale, chords, tempo
  },
  {
    name: 'BROOKSIDE',                                    // Tuesday: Tudors, big fall trees, joggers
    houses: { tudor: 6, shirtwaist: 2, bungalow: 2 },
    ground: { ...BASE_GROUND, grass: '#6b9a44', grassStripe: '#64913e', grassLight: '#8aab4f', grassDark: '#55803a' },
    trees: { green: 2, orange: 3, red: 3, gold: 2 },
    leaves: 0.45, leafColors: FALL_LEAVES,
    decor: { tree: 9, bush: 2, fountain: 1 },
    retainingWalls: 0.5, flags: 0, murals: 0, muralColors: [],
    obstacles: { jogger: 5, dog: 2, pothole: 2, car: 1, cone: 1, pullout: 2 },
    smoke: 0, streetcars: 0,
    bonus: { jumps: { cones: 1, car: 1, fountain: 1 }, targets: { mailboxes: 3, newsstand: 1, fountain: 1 }, sideline: 'joggers', sidelineGap: 55, murals: 0 },
    music: { bpm: 110, root: 67, scale: 'major', prog: [0, 3, 4, 0], swing: 0.05, seed: 23 },   // 8-bit track: key, scale, chords, tempo
  },
  {
    name: 'PLAZA',                                        // Wednesday: Spanish/Moorish-style shopping district
    houses: { plazaShop: 6, plazaApartment: 3, plazaTerrace: 2 },
    ground: { ...BASE_GROUND, grass: '#58a24c', grassStripe: '#519a46', sidewalk: '#e2d3b8', sidewalkJoint: '#c8b896', curb: '#f0e6d2', street: '#3f3a3a', streetDark: '#353030', streetLight: '#4d4747',
      paving: '#e7d8bc', pavingJoint: '#cdbb98', pavingAccent: '#d9c39c', brick: '#c98a62', brickJoint: '#a86a48' },
    paved: true,                                          // no lawns: tiled plazas, brick sidewalks, buildings packed side by side
    fillers: 0.7,                                         // chance a gap between buildings is filled with more buildings (decor only)
    shopSigns: ['CAFÉ', 'BOOKS', 'SHOES', 'GIFTS', 'TOYS', 'BAKERY', 'ART', 'TAPAS', 'HATS'],
    sidewalkDecor: 95,                                    // potted trees / flower planters along the sidewalks, this far apart
    trees: { green: 5, gold: 1 },
    leaves: 0, leafColors: FALL_LEAVES,
    decor: { planter: 3, pottedTree: 3, patio: 2, fountain: 1 },
    plazas: 0.55,                                         // chance a side yard becomes a paved plaza with a grand fountain
    lamps: 85,                                            // ornate lamp posts along the sidewalks, this far apart
    crosswalks: 600,                                      // brick crosswalks across the boulevard, this far apart
    retainingWalls: 0, flags: 0, murals: 0, muralColors: [],
    obstacles: { traffic: 3, median: 3, car: 2, skater: 1, pothole: 1, cone: 1 },
    smoke: 0, streetcars: 0,
    bonus: { jumps: { fountain: 3, cones: 1 }, targets: { fountain: 3, sign: 1, newsstand: 1 }, sideline: null, murals: 0 },
    music: { bpm: 112, root: 62, scale: 'mixo', prog: [0, 6, 3, 0], swing: 0.08, seed: 37 },   // 8-bit track: key, scale, chords, tempo
  },
  {
    name: 'WESTPORT',                                     // Thursday: houses + storefronts, more cars
    houses: { storefront: 5, bungalow: 2, shirtwaist: 2 },
    ground: { ...BASE_GROUND, grass: '#5a9446', grassStripe: '#538c40', sidewalk: '#c4c0b8', sidewalkJoint: '#a9a49a', street: '#36393f' },
    trees: { green: 4, orange: 1 },
    leaves: 0.08, leafColors: FALL_LEAVES,
    decor: { tree: 3, bush: 2, smoker: 3 },
    retainingWalls: 0.2, flags: 0, murals: 0, muralColors: [],
    obstacles: { car: 6, skater: 2, pothole: 2, cone: 2, dog: 1, pullout: 3 },
    smoke: 0.15, streetcars: 0,
    bonus: { jumps: { car: 2, cones: 2 }, targets: { sign: 3, newsstand: 2, smoker: 1 }, sideline: 'patios', lights: true, murals: 0 },
    music: { bpm: 126, root: 57, scale: 'minor', prog: [0, 5, 2, 6], swing: 0, seed: 41 },   // 8-bit track: key, scale, chords, tempo
  },
  {
    name: '18TH & VINE',                                  // Friday: brick blocks with jazz murals
    houses: { brickblock: 6, storefront: 3, shirtwaist: 1 },
    ground: { ...BASE_GROUND, grass: '#4f8a42', grassStripe: '#49823d', sidewalk: '#b9b2a6', sidewalkJoint: '#9d968a', street: '#2f3238', streetDark: '#282a30', streetLight: '#3c3f46' },
    trees: { green: 4, gold: 1 },
    leaves: 0.05, leafColors: FALL_LEAVES,
    decor: { tree: 3, bush: 1, smoker: 4 },
    retainingWalls: 0, flags: 0, murals: 0.85,
    muralColors: [
      ['#2b2d5c', '#ffd23f', '#ff5a5f', '#3ddc84'],
      ['#7a2e5c', '#f2c94c', '#2ec4b6', '#ff8c42'],
      ['#1f4e5f', '#e8a33d', '#f15bb5', '#9fd3f0'],
    ],
    obstacles: { car: 3, pothole: 3, cone: 3, skater: 2, dog: 1 },
    smoke: 0.2, streetcars: 0,
    bonus: { jumps: { cones: 2, car: 1 }, targets: { sign: 2, smoker: 2, newsstand: 1 }, sideline: null, murals: 1 },
    music: { bpm: 100, root: 65, scale: 'dorian', prog: [0, 3, 0, 4], swing: 0.18, seed: 53 },   // 8-bit track: key, scale, chords, tempo
  },
  {
    name: 'RIVER MARKET',                                 // Saturday: lofts, streetcar
    houses: { loft: 6, brickblock: 3, storefront: 2 },
    ground: { ...BASE_GROUND, grass: '#4f8a42', grassStripe: '#49823d', sidewalk: '#a8644a', sidewalkJoint: '#8a4c38', curb: '#d8cfc0', street: '#34363c' },
    trees: { green: 4, orange: 1 },
    leaves: 0.05, leafColors: FALL_LEAVES,
    decor: { tree: 3, bush: 2, smoker: 1 },
    retainingWalls: 0, flags: 0, murals: 0.2,
    muralColors: [['#3a3f6a', '#ffd23f', '#ff8c42', '#9fd3f0']],
    obstacles: { car: 3, pothole: 3, cone: 3, skater: 2 },
    smoke: 0.1,
    streetcars: 3,                                        // timed crossings on this day's route
    bonus: { jumps: { cones: 2, car: 2 }, targets: { newsstand: 2, sign: 2, mailboxes: 1 }, sideline: null, tracks: 2, murals: 0.2 },
    music: { bpm: 132, root: 64, scale: 'minor', prog: [0, 6, 5, 6], swing: 0, seed: 67 },   // 8-bit track: key, scale, chords, tempo
  },
  {
    name: 'GAME DAY',                                     // Sunday: red & gold, tailgates, hardest
    houses: { bungalow: 4, shirtwaist: 3, tudor: 2 },
    ground: { ...BASE_GROUND, grass: '#4fa04a', grassStripe: '#479542', laneLine: '#ffd23f' },
    trees: { orange: 3, red: 2, gold: 2, green: 2 },
    leaves: 0.25, leafColors: FALL_LEAVES,
    decor: { crowd: 5, grill: 4, tree: 2 },
    retainingWalls: 0.3, flags: 0.85, murals: 0, muralColors: [],
    obstacles: { fan: 5, car: 3, cone: 2, pothole: 2, dog: 1, pullout: 1 },
    smoke: 0.25, streetcars: 0,
    bonus: { jumps: { car: 2, cones: 2 }, targets: { smoker: 3, mailboxes: 1, sign: 1 }, sideline: 'crowd', sidelineGap: 60, murals: 0 },
    music: { bpm: 140, root: 62, scale: 'major', prog: [0, 3, 4, 4], swing: 0, seed: 79 },   // 8-bit track: key, scale, chords, tempo
  },
];
function theme() { return THEMES[game.day] || THEMES[0]; }

// House looks. Every style keeps the same footprint, porch, mailbox and
// window hit areas; only the drawing changes.
//   finish: brick | shirtwaist (stone/brick lower, siding upper) | tudor | stucco
//   roof:   gable (roofH = height) | tile (gable with clay tile rows) | flat
//   porch:  standard | deep (columns on stone piers) | stoop (shop awning) | canopy
const HOUSE_STYLES = {
  bungalow: {
    finish: 'brick', roof: 'gable', roofH: 16, wallH: [30, 36], porch: 'deep', door: 'plain', chimney: 0.6, yard: true,
    walls: ['#9c4a3a', '#8a5a44', '#7a3f33', '#a5623f'], roofs: ['#4a4f57', '#5b4a3f', '#3f4a3f'], trims: ['#efe6d6'],
  },
  shirtwaist: {
    finish: 'shirtwaist', roof: 'gable', roofH: 24, wallH: [44, 52], porch: 'standard', door: 'plain', chimney: 0.4, yard: true,
    walls: ['#e9e2cf', '#cfdde6', '#e8d8a8', '#d9e4d0'], lowers: ['#b9ab8f', '#a8543f', '#c7bba0'],
    roofs: ['#5b6b7a', '#4a4f57', '#6b4f4f'], trims: ['#f6f3ea'],
  },
  tudor: {
    finish: 'tudor', roof: 'gable', roofH: 40, wallH: [38, 46], porch: 'standard', door: 'arch', chimney: 0.8, yard: true,
    walls: ['#efe4c8', '#f2ead6'], roofs: ['#4a3f3a', '#3f3a45', '#5a4436'], trims: ['#3b2a20', '#2e2a28'],
  },
  spanish: {
    finish: 'stucco', roof: 'tile', roofH: 14, wallH: [32, 40], porch: 'standard', door: 'arch', chimney: 0.2, yard: true,
    walls: ['#f2dfc2', '#efd2b0', '#f5e6d0'], roofs: ['#c45a35', '#b8502f', '#cf6a3f'], trims: ['#6b4226'],
  },
  storefront: {
    finish: 'brick', roof: 'flat', wallH: [34, 40], porch: 'stoop', door: 'glass', paved: true,
    walls: ['#a5623f', '#6a7f8a', '#c9a55a', '#7a4f6a'], roofs: ['#55585f'], trims: ['#f6f3ea'],
    awnings: ['#d64545', '#2f9e6b', '#3a7bd5', '#e8a33d'],
  },
  brickblock: {
    finish: 'brick', roof: 'flat', wallH: [40, 50], porch: 'canopy', door: 'plain', paved: true, mural: true,
    walls: ['#8a3f30', '#9c5a3a', '#6e3a2e'], roofs: ['#4a4d55'], trims: ['#e8dcc0'],
  },
  // Plaza: cream/tan/peach stucco, clay tile roofs, arched windows; some
  // get a corner bell tower or domed tower (towers: chance of each).
  plazaShop: {
    finish: 'stucco', roof: 'tile', roofH: 10, wallH: [30, 38], porch: 'stoop', door: 'arch', paved: true, arches: true,
    walls: ['#f3e3c3', '#e6cfa3', '#f2c9a5', '#efd9b4', '#f4c2a6', '#f0b89a'], roofs: ['#b8502f', '#c45a35', '#a84a2c', '#cf6a3a'], trims: ['#6b4226', '#8a5a3a'],
    awnings: ['#8c2f2f', '#2f5d4a', '#2b3f66', '#b8862f', '#c4572f', '#3f7f7a'], towers: { bell: 0.08, dome: 0.12, point: 0.08 },
  },
  plazaApartment: {
    finish: 'stucco', roof: 'tile', roofH: 14, wallH: [46, 56], porch: 'canopy', door: 'arch', paved: true, arches: true, balconies: true,
    walls: ['#f2dcb8', '#ead2a8', '#f5d2b5', '#f3c4a8'], roofs: ['#b8502f', '#c45a35', '#cf6a3a'], trims: ['#6b4226'], towers: { bell: 0.05, dome: 0.18, point: 0.1 },
  },
  plazaTerrace: {   // 2-3 stories, flat roof with a tiled rooftop terrace, shop below
    finish: 'stucco', roof: 'terrace', wallH: [58, 72], porch: 'stoop', door: 'arch', paved: true, arches: true, balconies: true,
    walls: ['#f4c2a6', '#efd9b4', '#e6cfa3', '#f2c9a5'], roofs: ['#c9946a', '#d2a079'], trims: ['#6b4226', '#8a5a3a'],
    awnings: ['#8c2f2f', '#2f5d4a', '#2b3f66', '#b8862f', '#c4572f'], towers: { bell: 0, dome: 0.12, point: 0.12 },
  },
  loft: {
    finish: 'brick', roof: 'flat', wallH: [56, 66], porch: 'canopy', door: 'glass', paved: true, mural: true, tower: 0.35,
    walls: ['#7a3f33', '#8a5a44', '#5f4a40'], roofs: ['#3f4248'], trims: ['#2b2b35', '#e8dcc0'],
  },
};


// ---------------------------------------------------------------------
// 2. LAYOUT / COLORS
// Layout is described for the LEFT side; the right side is mirrored.
// ---------------------------------------------------------------------
const L = {
  houseX0: 16, wallX: 78,          // house footprint; wallX is the street-facing wall
  eaveX0: 12, eaveX1: 83, ridgeX: 47,
  porchX1: 96, porchHalf: 22, stepsX: 102,   // porch deck + front steps (drawn); hit area is CONFIG.porchHitHalf
  sidewalkX0: 110, sidewalkX1: 130,
  streetX0: 130, streetX1: 270,
  mailboxX: 104,
  fenceX: 100, decoX: 90, trashX: 118, targetX: 118,
  bikeMinX: 148, bikeMaxX: 252,
};

const COLORS = {
  bg: '#16202c',
  grass: '#5d9e4a', grassStripe: '#56953f',
  sidewalk: '#cfcabe', sidewalkJoint: '#b6b0a2', curb: '#ece8de',
  grassLight: '#79b85a', grassDark: '#4b8a3b',
  street: '#3b3f47', streetDark: '#32353c', streetLight: '#4a4e57', laneLine: '#f2c94c',
  trim: '#f6f3ea', outline: '#1a1c2c', shadow: 'rgba(0,0,0,0.22)', brick: '#9c4a3a',
  window: '#7fc4ea', windowShine: '#c9ecfb', windowBroken: '#27303b', crack: '#cfe9f7',
  doorPlain: '#7a5a43', doorSub: '#ff5a5f',
  porch: '#c79a6b', path: '#bdb6a6', post: '#6b5440',
  mailbox: '#6a707b', mailboxSub: '#ffd23f', flag: '#3ddc84',
  paper: '#f7f4ea', tire: '#1d1f24', shirt: '#ff8c42',
  cars: ['#d64545', '#3a7bd5', '#e0e0e0', '#2f9e6b', '#e8a33d'],
  carGlass: '#2a3b52', tail: '#ff4b4b',
  trash: '#5f7f6a', garbage: ['#c9b458', '#8a6a4a', '#e0e0e0'], fence: '#f4efe2',
  ramp: '#e8a33d', rampStripe: '#2b2b35', barrier: '#f4f1ea', barrierStripe: '#d64545',
  perfect: '#ffd23f', good: '#3ddc84', bad: '#ff5a5f', neutral: '#ffffff', glass: '#9fd3f0', debugProperty: '#4fa3ff',
  stone: '#b9ab8f', limestone: '#d8cfb8', water: '#4f9fd8', waterLight: '#bfe6ff',
  smoke: '#d9d6d0', smokeDark: '#b9b5ae', bronze: '#8a6a3a', brickPave: '#a5523f',
  rail: '#9aa0a8', tie: '#5a4130', streetcar: '#e9ecef', streetcarAccent: '#2a6f97',
  flagRed: '#d0312d', flagGold: '#f2b630',
};


// ---------------------------------------------------------------------
// 3. SETUP
// ---------------------------------------------------------------------
const canvas = document.getElementById('game');
let ctx = canvas.getContext('2d');   // swapped while redrawing the cached HUD

// Low-res pixel buffer the world is drawn into (see RENDER).
const buf = document.createElement('canvas');
let pix = buf.getContext('2d');   // current draw target (swapped while baking offscreen caches)
let renderEpoch = 1;   // bumped when the screen size changes: cached world images are rebuilt
// Graphics quality: setting 'auto' | 'high' | 'low'; level is what's in effect.
const gfx = { setting: 'auto', level: 'high', slowFor: 0, toastShown: false };
function gfxHigh() { return gfx.level === 'high'; }
const PAD = 8;   // spare art pixels around the buffer so screen shake never shows an edge

const view = { W: CONFIG.gameWidth, H: 700, scale: 1, offX: 0, offY: 0, dpr: 1, bikeY: 500, safeTop: 0, camZ: 0 };

// The screen canvas is a fixed low internal resolution (the game's logical
// size, ~400 px wide) scaled up by CSS with crisp pixels. Pixel art doesn't
// need devicePixelRatio, and this fills ~7x fewer pixels per frame on phones.
function resize() {
  const cssW = window.innerWidth;
  const cssH = window.innerHeight;
  view.dpr = 1;

  view.W = CONFIG.gameWidth;
  const ps = CONFIG.pixelSize;
  view.H = Math.round(clamp(view.W * cssH / cssW, CONFIG.minGameHeight, CONFIG.maxGameHeight) / ps) * ps;
  view.scale = Math.min(cssW / view.W, cssH / view.H);
  view.offX = (cssW - view.W * view.scale) / 2;
  view.offY = (cssH - view.H * view.scale) / 2;
  view.bikeY = Math.round(view.H * CONFIG.bikeScreenY / ps) * ps;
  canvas.width = view.W;
  canvas.height = view.H;
  renderEpoch++;   // cached world images depend on the screen size
  Object.assign(canvas.style, { left: `${view.offX}px`, top: `${view.offY}px`, width: `${view.W * view.scale}px`, height: `${view.H * view.scale}px` });
  ctx.imageSmoothingEnabled = false;

  buf.width = view.W / ps + PAD * 2;
  buf.height = view.H / ps + PAD * 2;
  pix.imageSmoothingEnabled = false;

  document.documentElement.style.setProperty('--gx', `${view.offX}px`);   // pause button stays in the game's top-right corner
  document.documentElement.style.setProperty('--gy', `${view.offY}px`);
  lastSat = readSafeTop();
  view.safeTop = Math.max(0, lastSat - view.offY) / view.scale;
}
// Height of the notch / Dynamic Island area in CSS px, measured with a hidden
// element (reading env() through a CSS variable isn't reliable). On iPhone it
// can still be 0 when the page first loads, so it's re-checked below.
const satProbe = document.createElement('div');
Object.assign(satProbe.style, { position: 'fixed', top: '0', left: '0', width: '0', height: 'env(safe-area-inset-top, 0px)', visibility: 'hidden', pointerEvents: 'none' });
document.body.appendChild(satProbe);
let lastSat = 0;
function readSafeTop() { return satProbe.getBoundingClientRect().height || 0; }
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', resize);
resize();
setInterval(() => { if (readSafeTop() !== lastSat) resize(); }, 500);   // the HUD moves below the notch once iOS reports it

// Saves go through SaveStore (saves.js): Capacitor Preferences in the app, localStorage on the web.
const storage = {
  get(key, fallback) { const v = SaveStore.get(key); return v === null ? fallback : v; },
  set(key, value) { SaveStore.set(key, value); },
};

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function lerp(a, b, t) { return a + (b - a) * t; }
function rand(a, b) { return a + Math.random() * (b - a); }
function pick(arr) { return arr[(Math.random() * arr.length) | 0]; }
function damp(a, b, k, dt) { return a + (b - a) * (1 - Math.exp(-k * dt)); }
function weightedPick(weights, rng = Math.random) {
  let total = 0;
  for (const k in weights) total += weights[k];
  let r = rng() * total;
  for (const k in weights) { r -= weights[k]; if (r <= 0) return k; }
  return Object.keys(weights)[0];
}
function pickR(arr, rng) { return arr[(rng() * arr.length) | 0]; }
// Small seeded RNG so a house slot looks the same every time a day is played.
function mulberry32(a) {
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// Mirror a left-side layout x to the given side (-1 left, +1 right).
function sideX(side, x) { return side < 0 ? x : view.W - x; }
// World z -> screen y (camZ is game.dist snapped to the pixel grid).
function sy(z) { return view.bikeY - (z - view.camZ); }


// ---------------------------------------------------------------------
// 4. GAME STATE
// ---------------------------------------------------------------------
// state: 'title' | 'menu' | 'cutscene' | 'playing' | 'crashed' | 'paused' | 'summary' | 'over'
// phase (while playing): 'route' -> 'bonus' -> 'outro'
const game = { state: 'title' };
const bike = { x: 200, vx: 0, spin: 0, crashed: false, airT: 0, h: 0, invuln: 0 };
const input = { steerTarget: 200, left: false, right: false };
const debug = { hitAreas: !RELEASE_BUILD && /[?&]debug=1/.test(location.search), taps: [], warned: new Set(), warnings: 0, blockers: [] };   // triple-tap the score (or H) toggles hit-area outlines; ?debug=1 starts with it on
let best = parseInt(storage.get(BEST_KEY, '0'), 10) || 0;

function resetGame() {
  Object.assign(game, {
    score: 0, lives: CONFIG.lives, day: 0, week: 1, runDay: 0, totalDelivered: 0,
    street: buildStreet(),
    overTitle: '', overReason: '', overShownAt: 0, runCoins: 0, continued: false, coinBump: 0,
    powerClock: 0, nextPowerAt: rand(CONFIG.powerEvery[0], CONFIG.powerEvery[1]),   // route time, carried across days
    tutorial: null, fpsSum: 0, fpsN: 0,
  });
  setupDay();
}

function startGame() {
  Monetization.noteRunStart();
  if (audio.settings.music !== 'off') startMusic();   // inside the tap that starts the run, so phones allow it
  sfx.dayStart();
  resetGame();
  if (tilt.enabled) calibrateTilt();   // "level" = how the phone is held right now
  game.state = 'playing';
  hideOverlay();
}

// Fresh world for game.day; score, lives and the street carry over.
function setupDay() {
  game.plan = dayPlan();
  game.mix = hazardMix();
  game.spawnLog = { spawned: {}, patterns: 0, rejected: 0, retried: 0 };   // for tests / debug
  Object.assign(game, {
    phase: 'route', time: 0, dist: 0, level: 0, housesPassedToday: 0, phaseTimer: 0,
    throwCooldown: 0, dayStartDelivered: game.totalDelivered,
    shake: 0, flash: 0, flashColor: COLORS.bad, crashTimer: 0, crashOutcome: '', crashReason: '',
    warnedObstacles: false, banners: [],
    houses: [], decor: [], obstacles: [], ramps: [], targets: [], lines: [], tracks: [], smokes: [], driveways: [], pavedLots: [], lights: [], trails: [], queuedThrow: 0, trailFx: [], trailAcc: 0, combo: 0, comboShield: CONFIG.comboKingForgive, secondWind: CONFIG.secondWindPerDay, pedalPhase: 0,
    flying: [], groundPapers: [], particles: [], pops: [],
    stats: {
      subs: 0, deliveries: 0, mailbox: 0, windows: 0, subWindows: 0, props: 0, targets: 0,
      routePoints: 0, perfectBonus: 0, bonusPoints: 0, startScore: game.score,
      perfect: false, lucky: false, bonusClean: false, added: 0, coins: 0, coinsDoubled: false,
    },
  });
  for (const tile of groundTiles.values()) releaseCanvas(tile.c);
  groundTiles.clear();   // new day: new neighborhood / layout
  for (const h of game.houses || []) if (h._cache) releaseCanvas(h._cache.c);
  Object.assign(bike, { x: 200, vx: 0, spin: 0, crashed: false, airT: 0, h: 0, invuln: 0, wobble: 0, airMax: 0, airH: 0 });
  Object.assign(game, { powerups: [], power: null, shield: false, eBoost: 0 });
  if (hasModel('ebike')) { bike.invuln = CONFIG.eBikeStartTime; game.eBoost = CONFIG.eBikeStartTime; }
  input.steerTarget = 200;
  pointers.clear();
  layoutDay();
  game.speed = targetSpeed();
  noteFurthest();
  debug.blockersDay = null;
  pushBanner(DAY_NAMES[game.day], `${game.stats.subs} SUBSCRIBER${game.stats.subs === 1 ? '' : 'S'}`, COLORS.neutral, CONFIG.introTime, `${theme().name} · WEEK ${game.week}`);
}

// Today's numbers from CONFIG.DIFFICULTY: week 1's day + perWeek, capped.
function dayPlan(day = game.day, week = game.week) {
  const D = CONFIG.DIFFICULTY, d = D.days[day], w = Math.max(0, week - 1), P = D.perWeek, M = D.max;
  return {
    houses: Math.min(M.houses, d.houses + P.houses * w),
    subShare: d.subShare,
    speed: Math.min(M.speed, d.speed + P.speed * w),
    topSpeed: Math.min(M.topSpeed, CONFIG.maxSpeed, d.topSpeed + P.topSpeed * w),
    obstacleGap: Math.max(D.minObstacleGap, d.obstacleGap * Math.pow(P.obstacleGap, w)),
    patternChance: Math.min(M.patternChance, P.patternChance * w),
    patternGap: D.patternGap.map((g) => Math.max(D.patternGapMin, g * Math.pow(D.patternGapPerWeek, Math.max(0, w - 1)))),
    powerEvery: Math.min(M.powerEvery, Math.pow(P.powerEvery, w)),
    bonusSeconds: Math.min(M.bonusSeconds, D.bonus.seconds + P.bonusSeconds * w),
    bonusTargets: Math.min(M.bonusTargets, Math.floor(D.bonus.targetsPerGroup + P.bonusTargets * w)),
  };
}
// Speed eases up from the day's start speed to its top speed as you pass its houses.
function speedFor(day, housesPassed) {
  const p = day === game.day && game.plan ? game.plan : dayPlan(day);
  return Math.min(CONFIG.maxSpeed, lerp(p.speed, p.topSpeed, clamp(housesPassed / p.houses, 0, 1)));
}
// Very first Monday only: a few obstacle-free seconds + the controls hint.
function isFirstDay() { return game.day === 0 && game.week === 1; }
function targetSpeed() {
  const tut = game.tutorial ? (game.tutorial.frozen ? 0 : CONFIG.tutorialSpeed) : 1;   // tutorial: slow, and stopped while it waits
  return tut * speedFor(game.day, game.housesPassedToday) * (hasModel('road') ? CONFIG.roadBikeSpeed : 1) * (game.eBoost > 0 ? CONFIG.eBikeBoost : 1);
}
// Where the bike can steer: the road, or (Fat Tire) up onto the sidewalk and lawn edge.
function bikeRange() {
  const extra = hasModel('fat') ? CONFIG.fatTireRange : 0;
  return [L.bikeMinX - extra, L.bikeMaxX + extra];
}

function pushBanner(title, sub, color, time, place) {
  game.banners.push({ title, sub, color, place, t: time, max: time });
}

function crash(o) {
  if (game.shield) { game.shield = false; crashSave('SHIELD!'); return; }
  if (riderHas('secondWind') && game.secondWind > 0) { game.secondWind--; crashSave('SECOND WIND!'); return; }
  bike.crashed = true; bike.airT = 0; bike.h = 0;
  game.state = 'crashed';
  game.crashTimer = CONFIG.crashDelay;
  pointers.clear();
  game.shake = CONFIG.shakeCrash;
  game.flash = 0.35; game.flashColor = COLORS.bad;
  burst(bike.x, game.dist, '#ffffff', CONFIG.particleCount + 6, 160);
  burst(bike.x, game.dist, COLORS.shirt, 8, 120);
  if (game.phase !== 'route') {
    // Bonus course: the bonus just ends, no life lost.
    game.bonus.clean = false;
    game.crashOutcome = 'bonusEnd';
    popText('BONUS OVER', bike.x, game.dist + 40, COLORS.bad, 26);
    sfx.crash(false);
    duckMusic();
    return;
  }
  game.lives--;
  game.crashReason = CRASH_REASONS[o.pull ? 'pullout' : o.type] || 'Wipeout!';
  game.crashOutcome = game.lives > 0 ? 'respawn' : 'over';
  popText(game.lives > 0 ? `CRASH! ${game.lives} LEFT` : 'CRASH!', bike.x, game.dist + 40, COLORS.bad, 26);
  sfx.crash(game.crashOutcome === 'over');
  duckMusic();
}

// Second Wind: the hit is shrugged off once per day. Wobble, blink, keep riding.
function crashSave(label) {
  bike.invuln = CONFIG.secondWindInvuln;
  bike.wobble = CONFIG.secondWindWobble;
  game.shake = Math.max(game.shake, 7);
  game.flash = 0.3; game.flashColor = COLORS.perfect;
  burst(bike.x, game.dist, COLORS.glass, 12, 140);
  popText(label, bike.x, game.dist + 40, COLORS.perfect, 24);
  sfx.clatter();
  sfx.boing();
}

function afterCrash() {
  bike.crashed = false; bike.spin = 0;
  if (game.crashOutcome === 'over') { endGame('Wipeout!', game.crashReason); return; }
  if (game.crashOutcome === 'bonusEnd') { showDaySummary(); return; }
  bike.invuln = CONFIG.respawnInvuln;
  game.obstacles = game.obstacles.filter((o) => Math.abs(o.z - game.dist) > CONFIG.respawnClear);
  game.state = 'playing';
}

function endGame(title, reason) {
  game.overTitle = title;
  game.overReason = reason;
  showGameOver();
}

const CRASH_REASONS = {
  dog: 'A dog got you.',
  pothole: 'Swallowed by a pothole.',
  car: 'You kissed a parked car.',
  skater: 'Tangled with a skateboarder.',
  fountain: 'Took a dip in a fountain.',
  traffic: 'Rear-ended a car on the boulevard.',
  cone: 'Plowed through the construction cones.',
  jogger: 'Collided with a jogger.',
  fan: 'Bowled over by an excited fan.',
  median: 'Jumped the median. Badly.',
  pullout: 'A car backed out of its driveway.',
  streetcar: 'Lost a race with the streetcar.',
};


// ---------------------------------------------------------------------
// 5. INPUT
// Each pointer starts "pending". It becomes a drag once it moves more than
// tapMaxMove; only drags steer. On release, a pending pointer that lasted
// <= tapMaxTime is a tap and throws. So a tap never steers and a drag
// never throws. Multiple fingers are tracked independently.
// ---------------------------------------------------------------------
const pointers = new Map();

// --- Tilt steering ---
// Phones steer by tilting left/right (gamma in portrait). "Level" is how the
// player holds the phone when a run (or day) starts; inside the dead zone the
// bike rides straight. Tilt sets sideways SPEED, so it's smooth and analog.
// No sensor, no permission, or no https -> drag-to-steer takes over.
const tilt = {
  listening: false, enabled: false, denied: false,
  raw: 0, smooth: 0, base: 0, last: 0,   // sideways lean in degrees: latest, smoothed, calibrated "level"
  home: 0,                               // "straight" before fine-tuning: true level, or the RECENTER TILT angle
  steer: 0,                              // final steering value -1..1 (debug readout)
  src: '', listenAt: 0,                  // gravity source: 'orient' (orientation angles) or 'motion' (accelerometer)
  cal: null,                             // calibration in progress
  sens: clamp(parseInt(storage.get(TILT_KEY, ''), 10) || CONFIG.tiltSensDefault, 1, 10),
  needsPermission: typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function',
};
const isTouchDevice = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);

// Sideways lean (degrees, + = right side down) from the "up" direction in the
// phone's own axes (x right, y top, z out of the screen). This is the same
// whether the phone is upright, leaned back or flat, where gamma alone goes
// haywire near upright. Follows the screen's rotation.
function leanFromUp(x, y, z) {
  const len = Math.hypot(x, y, z);
  if (!(len > 0)) return null;
  const a = ((screen.orientation && screen.orientation.angle) || window.orientation || 0) * Math.PI / 180;
  const side = -(x * Math.cos(a) - y * Math.sin(a)) / len;   // up along the screen's right edge, flipped
  return Math.asin(clamp(side, -1, 1)) * 180 / Math.PI;
}
function tiltSample(lean) {
  if (lean == null) return;
  tilt.raw = lean;
  tilt.last = performance.now();
  if (tilt.cal) { tilt.cal.sum += lean; tilt.cal.n++; }   // only readings that arrive during calibration count
  if (!tilt.enabled) {
    tilt.enabled = true;
    tilt.smooth = lean;
    tilt.base = tilt.home;
    if (game.state === 'playing') calibrateTilt();   // sensor came alive mid-ride (e.g. iPhone permission)
    updateSteerUI();
  }
}
function onOrientation(e) {
  if (e.gamma == null || e.beta == null) return;
  tilt.src = 'orient';
  // Gravity in the phone's axes from the orientation angles (alpha doesn't matter).
  const b = e.beta * Math.PI / 180, g = e.gamma * Math.PI / 180;
  tiltSample(leanFromUp(-Math.cos(b) * Math.sin(g), Math.sin(b), Math.cos(b) * Math.cos(g)));
}
// Fallback for phones without orientation data: the accelerometer's gravity.
function onMotion(e) {
  if (tilt.src === 'orient' || performance.now() - tilt.listenAt < 1000) return;   // orientation wins when it exists
  const a = e.accelerationIncludingGravity;
  if (!a || a.x == null || a.y == null || a.z == null) return;
  tilt.src = 'motion';
  tiltSample(leanFromUp(a.x, a.y, a.z));
}
function listenForTilt() {
  if (tilt.listening || !isTouchDevice) return;
  tilt.listening = true;
  tilt.listenAt = performance.now();
  window.addEventListener('deviceorientation', onOrientation);
  window.addEventListener('devicemotion', onMotion);
}
// iPhone only lets a page read motion after the player taps "enable".
async function requestTilt() {
  if (tilt.asking) return;
  tilt.asking = true;
  try {
    if ((await DeviceOrientationEvent.requestPermission()) === 'granted') listenForTilt();
    else tilt.denied = true;
  } catch (e) { tilt.denied = true; }
  tilt.asking = false;
  updateSteerUI();
}
function tiltActive() { return tilt.enabled && performance.now() - tilt.last < 1000; }
// Phones steer by tilt. Browsers without a permission step start listening
// right away; the others (iPhone, recent Chrome) ask on the first tap
// anywhere: iPhone shows its motion prompt, Chrome just says yes.
function tiltOnFirstTap() {
  if (!isTouchDevice || tilt.listening || tilt.denied || !window.isSecureContext) return;
  if (tilt.needsPermission) requestTilt(); else listenForTilt();
}
if (!tilt.needsPermission && window.isSecureContext) listenForTilt();
document.addEventListener('click', tiltOnFirstTap, true);
document.addEventListener('touchend', tiltOnFirstTap, true);
// Calibration: averages the lean over tiltCalTime of real readings while the
// world and every timer wait (update() returns early) and "HOLD STEADY" shows;
// a tap skips it. Runs at every run start, retry, continue, resume and after
// cutscenes. "Straight" is the phone held level (the lean is measured against
// gravity, so that's the same upright, leaned back or flat); the automatic
// calibration only fine-tunes it by tiltAutoTrim, so a phone tilted while
// tapping START doesn't leave the bike pulling to one side. RECENTER TILT
// (pause menu) makes the current hold "straight" on purpose, e.g. lying down.
function calibrateTilt() {
  if (!tilt.enabled) return;   // no sensor (desktop / drag): nothing to calibrate, no pause
  tilt.cal = { age: 0, held: 0, sum: 0, n: 0 };
}
function tickTiltCalibration(dt) {
  const c = tilt.cal;
  c.age += dt;
  if (c.n) c.held += dt;   // the clock starts with the first real reading
  if (c.held >= CONFIG.tiltCalTime || (!c.n && c.age >= CONFIG.tiltCalWait)) finishTiltCalibration();
}
function finishTiltCalibration() {
  const c = tilt.cal;
  if (!c) return;
  tilt.cal = null;
  if (!c.n && !tiltActive()) return;   // sensor silent: keep the last "level"
  const held = c.n ? c.sum / c.n : tilt.raw;   // skipped before a reading: the latest one
  if (c.manual) {
    tilt.home = clamp(held, -CONFIG.tiltMaxNeutral, CONFIG.tiltMaxNeutral);
    if (Math.abs(held) > CONFIG.tiltMaxNeutral) showToast('Hold your phone more level for best control');
    tilt.base = tilt.home;
  } else {
    if (tilt.home && Math.abs(held - tilt.home) > CONFIG.tiltHintAngle && Math.abs(held) <= CONFIG.tiltHintAngle) tilt.home = 0;   // back to holding it normally
    const off = held - tilt.home;
    tilt.base = tilt.home + (Math.abs(off) <= CONFIG.tiltAutoTrim ? off : 0);   // a slightly crooked grip is kept; a tilted phone isn't
    if (Math.abs(off) > CONFIG.tiltHintAngle) showToast('Hold your phone level to ride straight');
  }
  tilt.smooth = tilt.raw;   // start from where the phone is now, no lag
}
// Sideways steering speed from tilt: dead zone, then a gentle-to-hard curve up
// to full steering at tiltFullAngle (scaled by the sensitivity slider).
function tiltSteer() {
  const a = tilt.smooth - tilt.base, dz = CONFIG.tiltDeadZone;
  const full = CONFIG.tiltFullAngle * Math.pow(CONFIG.tiltSensStep, 5 - tilt.sens);   // higher sensitivity = less tilt needed
  const n = clamp((Math.abs(a) - dz) / Math.max(1, full - dz), 0, 1);
  tilt.steer = Math.sign(a) * Math.pow(n, CONFIG.tiltCurve);   // -1..1
  return tilt.steer * CONFIG.tiltMaxSteer;
}
// --- Touch / mouse ---
// With tilt on, every touch is a throw (left half = left, right half =
// right), fired on touch-down for speed. Without tilt, a pointer is "pending"
// until it moves more than tapMaxMove (then it's a drag and steers) or lifts
// within tapMaxTime (then it's a tap and throws). Taps never steer.
function toLogicalX(clientX) {
  const rect = canvas.getBoundingClientRect();
  return (clientX - rect.left) / view.scale;
}
function toLogicalY(clientY) {
  const rect = canvas.getBoundingClientRect();
  return (clientY - rect.top) / view.scale;
}
// Three quick taps on the score toggle the hit-area debug view (works on phones).
function scoreTap() {
  if (RELEASE_BUILD) return;   // no debug view in the Play build
  const now = performance.now();
  debug.taps = debug.taps.filter((t) => now - t < 700);
  debug.taps.push(now);
  if (debug.taps.length >= 3) { debug.taps = []; debug.hitAreas = !debug.hitAreas; game.trails = []; }
}

canvas.addEventListener('pointerdown', (e) => {
  if (game.state === 'cutscene') { e.preventDefault(); cutsceneTap(toLogicalX(e.clientX), toLogicalY(e.clientY)); return; }
  if (game.state !== 'playing') return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  e.preventDefault();
  if (tilt.cal) { finishTiltCalibration(); return; }   // tap skips "HOLD STEADY" (and doesn't throw)
  if (tutorialTap()) return;   // tutorial's last card: tap to start
  if (toLogicalX(e.clientX) < 150 && toLogicalY(e.clientY) < view.safeTop + 62) { scoreTap(); return; }   // score corner never throws
  if (tiltActive()) {
    throwPaper(toLogicalX(e.clientX) < view.W / 2 ? -1 : 1);
    return;
  }
  try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  pointers.set(e.pointerId, {
    startX: e.clientX, startY: e.clientY, lastX: e.clientX,
    t0: performance.now(), dragging: false,
  });
});

canvas.addEventListener('pointermove', (e) => {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  if (!p.dragging) {
    const dx = e.clientX - p.startX;
    const dy = e.clientY - p.startY;
    if (dx * dx + dy * dy > CONFIG.tapMaxMove * CONFIG.tapMaxMove) {
      p.dragging = true;
      p.lastX = p.startX;   // count the movement so far so steering doesn't lag
    }
  }
  if (p.dragging) {
    const d = (e.clientX - p.lastX) / view.scale;
    input.steerTarget = clamp(input.steerTarget + d * CONFIG.dragSensitivity * (riderHas('smoothRider') ? CONFIG.smoothSensitivity : 1), ...bikeRange());
    p.lastX = e.clientX;
  }
});

function endPointer(e, cancelled) {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  pointers.delete(e.pointerId);
  if (cancelled || p.dragging) return;
  if (performance.now() - p.t0 <= CONFIG.tapMaxTime) {
    throwPaper(toLogicalX(p.startX) < view.W / 2 ? -1 : 1);
  }
}
canvas.addEventListener('pointerup', (e) => endPointer(e, false));
canvas.addEventListener('pointercancel', (e) => endPointer(e, true));
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('gesturestart', (e) => e.preventDefault());   // iOS pinch

const KEYS_LEFT = ['ArrowLeft'];
const KEYS_RIGHT = ['ArrowRight'];
const KEYS_THROW_LEFT = ['KeyA', 'KeyZ'];
const KEYS_THROW_RIGHT = ['KeyD', 'KeyX'];

window.addEventListener('keydown', (e) => {
  if (Monetization.isBusy()) return;   // an ad / store dialog is up
  if (e.target && (e.target.tagName === 'TEXTAREA' || (e.target.tagName === 'INPUT' && e.target.type === 'text'))) return;   // typing feedback
  if (KEYS_LEFT.includes(e.code)) { input.left = true; e.preventDefault(); }
  else if (KEYS_RIGHT.includes(e.code)) { input.right = true; e.preventDefault(); }
  if (e.repeat) return;
  if (game.state === 'cutscene') {
    if (e.code === 'Escape') endCutscene();
    else if (e.code === 'Space' || e.code === 'Enter') { e.preventDefault(); advanceCutscene(); }
    return;
  }
  if (e.code === 'KeyH' && !RELEASE_BUILD) { debug.hitAreas = !debug.hitAreas; return; }
  if (game.state === 'over' && overUnlocked() && (e.code === 'KeyR' || e.code === 'KeyN')) {
    const go = e.code === 'KeyR' ? retryDay : startGame;
    Monetization.maybeShowInterstitial(() => { if (game.state === 'over') go(); });
    return;
  }
  if (e.code === 'KeyM') { cycleMusic(); return; }
  if (e.code === 'KeyP' || e.code === 'Escape') {
    if (game.state === 'playing') pauseGame();
    else if (game.state === 'paused' && !pauseUI.confirm.classList.contains('hidden')) showPauseView('main');   // Esc = NO
    else resumeGame();
    return;
  }
  if (KEYS_THROW_LEFT.includes(e.code)) throwPaper(-1);
  else if (KEYS_THROW_RIGHT.includes(e.code)) throwPaper(1);
  else if (e.code === 'Space' || e.code === 'Enter') {
    e.preventDefault();
    if (tutorialTap()) return;
    tryStartFromOverlay();
  }
});
window.addEventListener('keyup', (e) => {
  if (KEYS_LEFT.includes(e.code)) input.left = false;
  else if (KEYS_RIGHT.includes(e.code)) input.right = false;
});
window.addEventListener('blur', () => { input.left = input.right = false; pointers.clear(); });


// ---------------------------------------------------------------------
// 6. SPAWNING
// The street (house layout + who subscribes) is built once per game and
// re-ridden every day. layoutDay() turns it into this day's world.
// ---------------------------------------------------------------------
// One slot per possible house (the longest day). Each day uses the first
// slots on each side; subscribers stay with their slot from day to day.
function buildStreet() {
  const street = [];
  for (const side of [-1, 1]) {
    for (let i = 0; i < Math.ceil(CONFIG.DIFFICULTY.max.houses / 2); i++) {
      const len = rand(CONFIG.houseLenMin, CONFIG.houseLenMax);
      street.push({
        side, len, sub: false, newSub: false,
        seed: (Math.random() * 1e9) | 0,   // drives this slot's look each day
        props: makeProps(len),
      });
    }
  }
  return street;   // subscribers are added per day (ensureSubscribers)
}
// The slots a day uses: houses split between the sides (left gets the odd one).
function daySlots(day = game.day, week = game.week) {
  const n = dayPlan(day, week).houses, left = Math.ceil(n / 2);
  return [...game.street.filter((t) => t.side < 0).slice(0, left), ...game.street.filter((t) => t.side > 0).slice(0, n - left)];
}
// Longer days get more subscribers: at least subShare of the day's houses.
// Subscribers earned with perfect days stay on top of that.
function subsWanted(day = game.day, week = game.week) { const p = dayPlan(day, week); return Math.round(p.houses * p.subShare); }
function ensureSubscribers(slots, want) {
  const free = slots.filter((t) => !t.sub);
  let have = slots.length - free.length;
  while (have < want && free.length) { free.splice((Math.random() * free.length) | 0, 1)[0].sub = true; have++; }
}
function subsPlanned(day, week) { const slots = daySlots(day, week); return Math.max(subsWanted(day, week), slots.filter((t) => t.sub).length); }

// Props sit where they don't block the mailbox (22% along) or the porch (centre).
function makeProps(len) {
  const props = [];
  if (Math.random() < CONFIG.propChance) props.push({ type: 'trash', lx: L.trashX, off: len * 0.06 + 4, hw: 5, hz: 5 });
  const r = Math.random();
  if (r < 0.3) props.push({ type: 'fence', lx: L.fenceX, off: len * 0.86, hw: 3, hz: 14 });
  else if (r < 0.55) props.push({ type: 'flamingo', lx: L.decoX, off: len * 0.8, hw: 4, hz: 4 });
  else if (r < 0.75) props.push({ type: 'gnome', lx: L.decoX, off: len * 0.8, hw: 4, hz: 4 });
  return props;
}

// Houses are spaced by TIME: one roughly every houseInterval seconds per side
// at the speed you'll be riding there, so faster days spread them out instead
// of cramming them together. The gaps become side yards.
function layoutDay() {
  const th = theme(), z0 = CONFIG.routeLeadIn, used = daySlots();
  ensureSubscribers(used, subsWanted());
  let end = 0;
  for (const side of [-1, 1]) {
    const slots = used.filter((t) => t.side === side);
    let z = z0 + (side > 0 ? CONFIG.houseInterval * speedFor(game.day, 0) * 0.5 : 0);   // sides alternate
    slots.forEach((tpl, i) => {
      const rng = mulberry32(tpl.seed + game.day * 7919);   // same slot + day = same look
      const h = makeHouse(tpl, side, z, tpl.len, rng, false);
      game.houses.push(h);
      if (tpl.sub) game.stats.subs++;
      const step = houseStep(tpl.len, speedFor(game.day, i * 2), rng);
      if (i < slots.length - 1) decorateGap(side, z + tpl.len, z + step, rng, HOUSE_STYLES[h.style]);   // the bonus course continues the street after the last one
      end = Math.max(end, z + tpl.len);
      z += step;
    });
  }
  game.routeEndZ = end + 40;
  setPropertyBounds();
  if (th.paved) for (const side of [-1, 1]) fillWithBuildings(side, -view.H - 200, z0 - 50, mulberry32(game.day * 31 + side + 7));
  else addTrees(-view.H, z0 - 40);

  if (hazardUnlocked('streetcar')) for (let k = 1; k <= (th.streetcars || 0); k++) addStreetcar(z0 + (end - z0) * k / (th.streetcars + 1));

  game.nextObstacleZ = z0 + (isFirstDay() ? CONFIG.graceTime * game.plan.speed : 300);

  const bz0 = game.routeEndZ + CONFIG.bonusGap;
  const bonusSpeed = speedFor(game.day, game.plan.houses);
  buildBonus(bz0, bz0 + game.plan.bonusSeconds * bonusSpeed);
  addLamps(-view.H, game.bonus.z1 + 400);
  addSidewalkDecor(-view.H, game.bonus.z1 + 400);
  clearScoringZones();
}

// --- Keep decorations off scoring targets ---
// Every mailbox, porch, bonus target and ramp gets a clear zone. A decoration
// in it is slid along the street until it's clear (or dropped if there's no
// room); the target never moves. Tall things block what's BEHIND them on
// screen, so the zone reaches further on the far side of a prop.
const PROP_SIZE = {   // [half-width, half-depth, height]
  tree: [16, 14, 60], bush: [12, 6, 12], fountain: [16, 12, 30], grandFountain: [30, 20, 44], planter: [7, 5, 10],
  smoker: [10, 8, 24], grill: [9, 7, 18], crowd: [22, 8, 26], lamp: [10, 3, 42], patio: [13, 10, 24],
  jogside: [6, 4, 22], sidefence: [37, 2, 12], lightPost: [3, 3, 30], signal: [7, 2, 36], pottedTree: [10, 8, 28],
};
function propBox(d) {
  const [rx, rz, h] = PROP_SIZE[d.type] || [10, 8, 20], k = d.type === 'grandFountain' ? d.s : 1;
  const x = d.type === 'sidefence' ? sideX(d.side, 55) : d.x;
  return { x, z: d.z, rx: rx * k, rz: rz * k, h: h * k };
}
function scoringSpots() {
  const spots = [];
  for (const h of game.houses) {
    if (h.scenery) continue;
    spots.push({ kind: 'mailbox', h, x: sideX(h.side, L.mailboxX), z: h.mailZ, rx: 8, rz: 8 });
    spots.push({ kind: 'porch', h, x: sideX(h.side, 92), z: h.z + h.len / 2, rx: 12, rz: L.porchHalf });
  }
  for (const t of game.targets) spots.push({ kind: 'bonus target', t, x: sideX(t.side, t.lx), z: t.z, rx: 10, rz: CONFIG.targetHalf * CONFIG.BONUS_TARGET_HITBOX_SCALE });
  for (const r of game.ramps) spots.push({ kind: 'ramp', r, x: r.x, z: r.z, rx: r.w / 2, rz: r.h / 2 });
  return spots;
}
function propBlocks(b, t) {
  const gap = CONFIG.targetSafeRadius;
  if (Math.abs(b.x - t.x) >= b.rx + t.rx + gap) return false;
  const dz = t.z - b.z;   // > 0: the target is further up the street than the prop
  return dz > -(b.rz + t.rz + gap) && dz < b.rz + t.rz + gap + b.h * CONFIG.heightY;
}
function lotOK(d, z, b) {   // decorations in a yard stay out of the buildings
  const side = (d.side !== undefined ? d.side : d.x < view.W / 2 ? -1 : 1);
  const lx = side < 0 ? b.x : view.W - b.x;
  if (lx - b.rx > L.sidewalkX0 - 4) return true;   // on the sidewalk: buildings don't matter
  return !game.houses.some((h) => h.side === side && z + b.rz > h.z - 4 && z - b.rz < h.z + h.len + 4);
}
const OPTIONAL_DECOR = new Set(['planter', 'pottedTree', 'patio', 'bush', 'crowd', 'jogside', 'sidefence', 'tree']);
function clearScoringZones() {
  game.decor.forEach((d, i) => { d.optional = OPTIONAL_DECOR.has(d.type) && i % 2 === 1; });   // skipped in low quality
  const spots = scoringSpots();
  const blocked = (b) => spots.some((t) => propBlocks(b, t));
  game.decor = game.decor.filter((d) => {
    const b = propBox(d);
    if (!blocked(b)) return true;
    for (let k = 1; k <= 24; k++) {
      const z = d.z + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 8;
      const nb = { ...b, z };
      if (!blocked(nb) && lotOK(d, z, nb)) { d.z = z; return true; }
    }
    return false;   // no room nearby: leave it out today
  });
  for (const ln of game.lights) ln.posts = ln.posts.filter((z) => !blocked({ x: sideX(ln.side, 108), z, ...{ rx: 3, rz: 3, h: 30 } }));
  for (const tr of game.tracks) {   // streetcar crossing signals stand by the curb
    if (!tr.car) continue;
    const sig = (z) => [-1, 1].map((sd) => ({ x: sideX(sd, 114), z: z - 12, rx: 7, rz: 2, h: 36 }));
    if (!sig(tr.z).some(blocked)) continue;
    for (let k = 1; k <= 30; k++) {
      const z = tr.z + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 10;
      if (!sig(z).some(blocked)) { tr.z = z; tr.car.z = z; break; }
    }
  }
}

// Ornate lamp posts along both sidewalks (THEMES[].lamps = spacing).
function addLamps(zFrom, zTo) {
  const gap = theme().lamps;
  if (!gap) return;
  for (const side of [-1, 1]) {
    for (let z = zFrom + (side > 0 ? gap / 2 : 0); z < zTo; z += gap) game.decor.push({ type: 'lamp', x: sideX(side, 127), z });
  }
}

// Plaza sidewalks: potted trees and flower planters between the lamp posts.
function addSidewalkDecor(zFrom, zTo) {
  const gap = theme().sidewalkDecor;
  if (!gap) return;
  for (const side of [-1, 1]) {
    let k = 0;
    for (let z = zFrom + gap * 0.5 + (side > 0 ? gap * 0.25 : 0); z < zTo; z += gap, k++) {
      game.decor.push({ type: k % 2 ? 'planter' : 'pottedTree', x: sideX(side, 121), z, seed: (k * 37 + (side > 0 ? 11 : 0)) % 100 });
    }
  }
}

// Each lot reaches propertyMargin into its side yards, but never past the
// halfway point to the neighbor, so two properties never overlap.
function setPropertyBounds() {
  for (const side of [-1, 1]) {
    const hs = game.houses.filter((h) => h.side === side && !h.scenery).sort((a, b) => a.z - b.z);
    hs.forEach((h, i) => {
      const before = i > 0 ? (h.z - (hs[i - 1].z + hs[i - 1].len)) / 2 : CONFIG.propertyMargin;
      const after = i < hs.length - 1 ? (hs[i + 1].z - (h.z + h.len)) / 2 : CONFIG.propertyMargin;
      h.propZ0 = h.z - Math.min(CONFIG.propertyMargin, before);
      h.propZ1 = h.z + h.len + Math.min(CONFIG.propertyMargin, after);
    });
  }
}

// Start-to-start distance for the next house at this speed.
function houseStep(len, speed, rng) {
  const jitter = 1 + (rng() * 2 - 1) * CONFIG.houseIntervalJitter;
  return Math.max(len + CONFIG.yardMin, CONFIG.houseInterval * speed * jitter);
}

// One house in this day's neighborhood style. Scenery houses (bonus course)
// have no subscriber, mailbox or props and can't be scored on.
function makeHouse(tpl, side, z, len, rng, scenery) {
  const th = theme();
  const style = weightedPick(th.houses, rng), st = HOUSE_STYLES[style];
  const muralChance = scenery ? th.bonus.murals : th.murals;
  return {
    tpl, side, z, len, scenery,
    sub: !scenery && tpl.sub, newSub: !scenery && tpl.newSub,
    delivered: false, passed: false, missed: false, windows: [false, false],
    mailZ: z + len * 0.22,
    propZ0: z - CONFIG.propertyMargin, propZ1: z + len + CONFIG.propertyMargin,   // trimmed to the side yards in layoutDay
    style, seed: scenery ? (rng() * 1e9) | 0 : tpl.seed,
    wall: pickR(st.walls, rng), roof: pickR(st.roofs, rng), trim: pickR(st.trims, rng),
    lower: st.lowers ? pickR(st.lowers, rng) : null,
    accent: st.awnings ? pickR(st.awnings, rng) : null,
    wallH: Math.round(lerp(st.wallH[0], st.wallH[1], rng()) / 2) * 2,
    chimney: rng() < (st.chimney || 0),
    tower: rng() < (st.tower || 0),
    retaining: !!st.yard && rng() < th.retainingWalls,
    flags: rng() < th.flags,
    mural: st.mural && th.muralColors.length && rng() < muralChance ? pickR(th.muralColors, rng) : null,
    spire: st.towers ? pickSpire(st.towers, rng()) : null,
    props: scenery ? [] : tpl.props.map((p) => ({ ...p, z: z + p.off, knocked: false })),
  };
}

function pickSpire(towers, r) { const pt = towers.point || 0; return r < towers.bell ? 'bell' : r < towers.bell + towers.dome ? 'dome' : r < towers.bell + towers.dome + pt ? 'point' : null; }

// Side yard between two houses: maybe a driveway, maybe a fence along the
// lot line, then trees / fountains / smokers / crowds from the theme.
function decorateGap(side, za, zb, rng, st) {
  const gap = zb - za, th = theme();
  if (th.paved) { plazaGap(side, za, zb, rng); return; }
  if (gap < 30) return;
  if (th.plazas && gap > 110 && rng() < th.plazas) {   // paved plaza with a grand fountain
    game.pavedLots.push({ side, z0: za, z1: zb });
    game.decor.push({ type: 'grandFountain', x: sideX(side, 58), z: (za + zb) / 2, s: Math.min(1.25, (gap - 30) / 110) });
    for (const pz of [za + 10, zb - 10]) game.decor.push({ type: 'planter', x: sideX(side, 96), z: pz, seed: (rng() * 100) | 0 });
    return;
  }
  let from = za;
  if (st.yard && gap > 70 && rng() < CONFIG.drivewayChance) {
    game.driveways.push({ side, z0: za + 8, z1: za + 32 });
    from = za + 40;
  }
  if (st.yard && gap > 90 && rng() < CONFIG.sideFenceChance) game.decor.push({ type: 'sidefence', side, z: zb - 10 });
  const n = Math.max(1, Math.floor((zb - from) / 95));
  for (let k = 0; k < n; k++) game.decor.push(makeDecor(side, lerp(from, zb - 12, (k + 0.5) / n), rng));
}

// Plaza: no side yards. A gap becomes more buildings (narrow alleys between),
// a small courtyard with a fountain, or a café terrace with planters.
function plazaGap(side, za, zb, rng) {
  const gap = zb - za, th = theme();
  if (gap < 30) { game.decor.push({ type: 'planter', x: sideX(side, 60), z: (za + zb) / 2, seed: (rng() * 100) | 0 }); return; }
  const r = rng();
  if (gap >= 70 && r < th.fillers) { fillWithBuildings(side, za + 8, zb - 8, rng); return; }
  if (gap > 110 && r < th.fillers + (1 - th.fillers) * 0.6) {
    game.pavedLots.push({ side, z0: za, z1: zb });
    game.decor.push({ type: 'grandFountain', x: sideX(side, 58), z: (za + zb) / 2, s: Math.min(1.25, (gap - 30) / 110) });
    for (const pz of [za + 10, zb - 10]) game.decor.push({ type: 'planter', x: sideX(side, 96), z: pz, seed: (rng() * 100) | 0 });
    return;
  }
  const n = Math.max(1, Math.floor(gap / 45));   // café terrace
  for (let k = 0; k < n; k++) game.decor.push({ type: 'patio', x: sideX(side, lerp(34, 70, rng())), z: lerp(za + 16, zb - 16, (k + 0.5) / n), seed: (rng() * 1e6) | 0 });
  game.decor.push({ type: 'pottedTree', x: sideX(side, 92), z: (za + zb) / 2, seed: (rng() * 100) | 0 });
}
// Decor-only buildings packed into a stretch of street (no subscriber, no mailbox,
// papers fly straight through them, so scoring is exactly as before).
function fillWithBuildings(side, z0, z1, rng) {
  let z = z0;
  while (z1 - z >= 40) {
    const len = Math.min(z1 - z, lerp(48, 110, rng()));
    if (z1 - z - len < 40) {   // no sliver left over
      const h = makeHouse(null, side, z, z1 - z, rng, true);
      h.filler = true; game.houses.push(h);
      return;
    }
    const h = makeHouse(null, side, z, len, rng, true);
    h.filler = true; game.houses.push(h);
    z += len + 6;   // narrow alley
  }
}

// Something for the gap between two houses (decor only, papers fly past).
function makeDecor(side, z, rng) {
  const th = theme(), type = weightedPick(th.decor, rng);
  switch (type) {
    case 'tree': return { type, x: sideX(side, lerp(26, 52, rng())), z, pal: weightedPick(th.trees, rng) };
    case 'fountain': return { type, x: sideX(side, lerp(66, 78, rng())), z };
    case 'planter': return { type, x: sideX(side, lerp(84, 96, rng())), z, seed: (rng() * 100) | 0 };
    case 'pottedTree': return { type, x: sideX(side, lerp(60, 92, rng())), z, seed: (rng() * 100) | 0 };
    case 'patio': return { type, x: sideX(side, lerp(40, 80, rng())), z, seed: (rng() * 1e6) | 0 };
    case 'smoker':
    case 'grill': return { type, x: sideX(side, lerp(50, 70, rng())), z };
    case 'crowd': return { type, x: sideX(side, lerp(58, 78, rng())), z, n: 3 + ((rng() * 3) | 0), seed: (rng() * 1e6) | 0 };
    default: return { type: 'bush', x: sideX(side, lerp(84, 92, rng())), z };
  }
}

function addTrees(zFrom, zTo) {
  const th = theme();
  for (const side of [-1, 1]) {
    for (let z = zFrom + rand(0, 60); z < zTo; z += rand(80, 130)) {
      game.decor.push(Math.random() < 0.75
        ? { type: 'tree', x: sideX(side, rand(24, 80)), z, pal: weightedPick(th.trees) }
        : { type: 'bush', x: sideX(side, rand(24, 80)), z });
    }
  }
}

// Streetcar: crosses the road on rails. It starts moving streetcarLead
// seconds before you arrive (bell + lights streetcarWarn seconds earlier)
// and is part-way across when you get there: ride on the side it came from.
function addStreetcar(z) {
  const dir = Math.random() < 0.5 ? -1 : 1;
  const car = {
    type: 'streetcar', z, dir, w: 170, h: 26, x: view.W / 2 - dir * (view.W / 2 + 100),
    arriveX: view.W / 2 + dir * CONFIG.streetcarClear, active: false, warned: false, vx: 0,
  };
  game.obstacles.push(car);
  game.tracks.push({ z, car });
}
function nearTrack(z) { return game.tracks.some((tr) => Math.abs(tr.z - z) < 170); }
function onTracks(o) { return game.tracks.some((tr) => tr.car && Math.abs(tr.z - o.z) < o.h / 2 + 30); }

// --- Moving cars ---
// A moving car looks down its lane. If something is there (a parked car, a
// slower car, a median, cones, a closed streetcar crossing) it slides into a
// clear lane if there is one, otherwise it slows and stops behind it. It is
// never moved into anything: every step is checked first.
const CAR_SOLID = new Set(['car', 'traffic', 'median', 'cone', 'barrier', 'fountain', 'skater']);
function trafficLanes() { return [L.bikeMinX + 12, view.W / 2, L.bikeMaxX - 12]; }   // outer lanes pass a centre median
function shuffleLanes() { return trafficLanes().sort(() => Math.random() - 0.5); }
function solidSpan(b) {   // x-extent of an obstacle, including a skater's weave
  const hw = b.type === 'skater' ? CONFIG.skaterWeave + b.w / 2 : b.w / 2, x = b.type === 'skater' ? b.baseX : b.x;
  return [x - hw, x + hw];
}
// Nearest solid thing (other than o) overlapping x +- hw between zFrom and zTo.
function laneBlocker(o, x, zFrom, zTo, hw = o.w / 2) {
  let best = null;
  for (const b of game.obstacles) {
    if (b === o || !CAR_SOLID.has(b.type)) continue;
    const [b0, b1] = solidSpan(b);
    if (b1 <= x - hw - 2 || b0 >= x + hw + 2) continue;
    if (b.z + b.h / 2 <= zFrom || b.z - b.h / 2 >= zTo) continue;
    if (!best || b.z - b.h / 2 < best.z - best.h / 2) best = b;
  }
  return best;
}
function crossingClosed(car) {
  const gone = car.active && (car.dir > 0 ? car.x > view.W + 90 : car.x < -90);
  return car.warned && !gone;
}
// Stop line for a closed streetcar crossing ahead of something moving +z (dir 1) or -z (dir -1).
function crossingStop(o, dir) {
  let stopAt = null;
  for (const tr of game.tracks) {
    if (!tr.car || !crossingClosed(tr.car)) continue;
    if (dir > 0) {
      const line = tr.z - 13 - CONFIG.trafficGap - o.h / 2;   // where the centre must stop
      if (o.z <= line + 1 && (stopAt === null || line < stopAt)) stopAt = line;
    } else {
      const line = tr.z + 13 + CONFIG.trafficGap + o.h / 2;
      if (o.z >= line - 1 && (stopAt === null || line > stopAt)) stopAt = line;
    }
  }
  return stopAt;
}
// Skaters and joggers wait at a closed crossing instead of rolling into the streetcar.
function crossingHold(o, dz) {
  const line = crossingStop(o, Math.sign(dz));
  return line !== null && (dz > 0 ? o.z + dz > line : o.z + dz < line);
}
// A skater rolling up behind a moving car that has stopped waits instead of going through it.
function carAhead(o, dz) {
  const [x0, x1] = solidSpan(o), front = o.z + o.h / 2;
  return game.obstacles.some((b) => b.type === 'traffic' && b.x + b.w / 2 > x0 && b.x - b.w / 2 < x1 &&
    b.z - b.h / 2 >= front - 1 && b.z - b.h / 2 < front + dz + 4);
}
function overlapsVehicle(o) {
  return game.obstacles.some((b) => b !== o && (b.type === 'car' || b.type === 'traffic') &&
    Math.abs(b.x - o.x) < (b.w + o.w) / 2 + 4 && Math.abs(b.z - o.z) < (b.h + o.h) / 2 + CONFIG.trafficGap);
}
function updateTraffic(o, dt) {
  const rear = o.z - o.h / 2, front = o.z + o.h / 2;
  const look = front + Math.max(o.speed, 60) * CONFIG.trafficLookAhead + CONFIG.trafficGap;
  // Finish a lane change, one checked step at a time.
  if (o.tx !== undefined && o.tx !== o.x) {
    const step = CONFIG.trafficLaneSpeed * dt, nx = Math.abs(o.tx - o.x) <= step ? o.tx : o.x + Math.sign(o.tx - o.x) * step;
    if (!laneBlocker(o, nx, rear - 2, front + 2)) o.x = nx;
  }
  const merging = o.tx !== undefined && o.tx !== o.x;
  let b = laneBlocker(o, o.x, rear - 1, look);
  if (b && !merging) {   // try the nearest clear lane (the whole slide must be clear too)
    for (const lx of trafficLanes().sort((p, q) => Math.abs(p - o.x) - Math.abs(q - o.x))) {
      if (lx === o.x) continue;
      const lo = Math.min(lx, o.x), hi = Math.max(lx, o.x);
      const slideEnd = front + o.speed * Math.abs(lx - o.x) / CONFIG.trafficLaneSpeed + CONFIG.trafficGap;   // where it is when the slide ends
      if (slideEnd < b.z - b.h / 2 &&                                               // room to finish the slide before it
          !laneBlocker(o, (lo + hi) / 2, rear - CONFIG.trafficGap, slideEnd, (hi - lo + o.w) / 2) &&  // nothing beside it on the way over
          !laneBlocker(o, lx, rear - CONFIG.trafficGap, look)) {                     // and the new lane is clear ahead
        o.tx = lx; b = null; break;
      }
    }
  }
  let want = o.cruise;
  if (b) {
    const bv = b.type === 'traffic' ? b.speed : b.type === 'skater' ? CONFIG.skaterSpeed : 0;
    const room = (b.z - b.h / 2) - front - CONFIG.trafficGap * 2;   // stop with room to pull out around it later
    want = clamp(bv + room * 2, 0, o.cruise);
  }
  const stop = crossingStop(o, 1);
  if (stop !== null) want = Math.min(want, Math.max(0, (stop - o.z) * 2));
  const bonusLine = game.routeEndZ + CONFIG.bonusGap - 40 - o.h / 2;   // never onto the bonus course
  want = Math.min(want, Math.max(0, (bonusLine - o.z) * 2));
  o.speed = want < o.speed ? Math.max(want, o.speed - CONFIG.trafficBrake * dt) : Math.min(want, o.speed + CONFIG.trafficAccel * dt);
  // Hard rule: the step forward may not touch anything.
  let nz = o.z + o.speed * dt;
  const hitB = laneBlocker(o, o.x, front - 1, nz + o.h / 2 + CONFIG.trafficGap / 2);
  if (hitB) nz = Math.min(nz, Math.max(o.z, hitB.z - hitB.h / 2 - CONFIG.trafficGap / 2 - o.h / 2));
  if (stop !== null) nz = Math.min(nz, Math.max(o.z, stop));
  nz = Math.min(nz, Math.max(o.z, bonusLine));
  if (nz - o.z < o.speed * dt) o.speed = (nz - o.z) / Math.max(dt, 1e-6);
  o.z = nz;
}

// Bonus course: ramps that jump full-width barriers, roadside targets,
// and half-width barriers to weave through.
// Bonus course: the same neighborhood keeps going (scenery houses, yards,
// theme touches) with ramps that jump KC-style obstacles and targets on
// things that belong on a city street.
function buildBonus(z0, z1) {
  const th = theme(), B = th.bonus;
  game.bonus = { z0, z1, clean: true };
  game.lines.push({ z: z0 }, { z: z1 });
  const rng = mulberry32(game.street[0].seed + game.day * 131 + game.week * 977);
  const speed = speedFor(game.day, game.plan.houses);

  for (const side of [-1, 1]) {
    let z = game.routeEndZ + 40 + (side > 0 ? CONFIG.houseInterval * speed * 0.5 : 0);
    while (z < z1 + 500) {
      const len = lerp(CONFIG.houseLenMin, CONFIG.houseLenMax, rng());
      const h = makeHouse(null, side, z, len, rng, true);
      game.houses.push(h);
      const st = HOUSE_STYLES[h.style];
      if (B.sideline === 'patios' && st.paved) {
        for (const f of [0.3, 0.7]) game.decor.push({ type: 'patio', x: sideX(side, 94), z: z + len * f, seed: (rng() * 1e6) | 0 });
      }
      const step = houseStep(len, speed, rng);
      decorateGap(side, z + len, z + step, rng, st);
      z += step;
    }
    if (B.lights) {
      const posts = [];
      for (let pz = game.routeEndZ; pz < z1 + 400; pz += 60) posts.push(pz);
      game.lights.push({ side, posts });
    }
    if (B.sideline === 'joggers' || B.sideline === 'crowd') {
      for (let zz = z0 - 150; zz < z1 + 150; zz += B.sidelineGap * lerp(0.8, 1.2, rng())) {
        game.decor.push(B.sideline === 'joggers'
          ? { type: 'jogside', x: sideX(side, 126), z: zz, phase: rng() * 6 }
          : { type: 'crowd', x: sideX(side, 100), z: zz, n: 3 + ((rng() * 3) | 0), seed: (rng() * 1e6) | 0 });
      }
    }
  }
  for (let k = 0; k < (B.tracks || 0); k++) game.tracks.push({ z: lerp(z0, z1, (k + 0.5) / B.tracks) + 60, car: null });

  const mid = view.W / 2, streetW = L.streetX1 - L.streetX0;
  let z = z0 + 240, side = rng() < 0.5 ? -1 : 1;
  while (z < z1 - 260) {
    switch (weightedPick(CONFIG.bonusWeights, rng)) {
      case 'jump':
        addJump(z, weightedPick(B.jumps, rng), rng);
        z += 380;
        break;
      case 'targets': {   // alternating sides, at least targetMinGap seconds apart on the same side (more each week)
        const step = Math.max(100, CONFIG.targetMinGap * speed / 2), n = game.plan.bonusTargets;
        for (let i = 0; i < n; i++) { addTargets(side, z + i * step, weightedPick(B.targets, rng)); side = -side; }
        z += step * n + 60;
        break;
      }
      case 'slalom':
        for (let i = 0; i < 3; i++) {
          game.obstacles.push({ type: 'barrier', x: mid + side * streetW * 0.2, z: z + i * 130, w: streetW * 0.6, h: 8 });
          side = -side;
        }
        z += 460;
        break;
    }
  }
}

// Ramp, then something to jump: a fountain, a parked car across the road, or
// a row of cones. Cones fill the rest of the road so the jump is the way over.
function addJump(z, kind, rng) {
  const mid = view.W / 2, oz = z + 95;
  game.ramps.push({ x: mid + (rng() < 0.5 ? -1 : 1) * lerp(30, 44, rng()), z, w: 48, h: 34, used: false });
  let w = 0;   // width of the middle piece; cones overlap its edges so there's no gap to sneak through
  if (kind === 'fountain') {
    w = 60;
    game.obstacles.push({ type: 'fountain', x: mid, z: oz, w, h: 36 });
  } else if (kind === 'car') {
    w = 80;
    game.obstacles.push({ type: 'car', cross: true, x: mid, z: oz, w, h: 34, color: pickR(COLORS.cars, rng) });
  }
  for (let x = L.streetX0 + 8; x <= L.streetX1 - 8; x += 14) {
    if (!w || x <= mid - w / 2 + 6 || x >= mid + w / 2 - 6) game.obstacles.push({ type: 'cone', x, z: oz, w: 12, h: 10 });
  }
}

// Roadside targets (+300 each): a row of mailboxes, a sidewalk sign, a
// newsstand, a BBQ smoker or a fountain basin.
function addTargets(side, z, kind) {   // one target at the sidewalk edge, in the paper's path
  game.targets.push({ side, lx: CONFIG.targetLx - (kind === 'fountain' ? 4 : 0), z, hit: false, kind: kind === 'mailboxes' ? 'mailbox' : kind });
}
// Target hit box: BONUS_TARGET_HITBOX_SCALE x the drawn target.
function targetBox(t) {
  const k = CONFIG.BONUS_TARGET_HITBOX_SCALE, hx = 6 * k, hz = CONFIG.targetHalf * k;
  return [t.lx - hx, t.lx + hx, t.z - hz, t.z + hz];
}

// --- Which hazards today: the neighborhood's mix, limited to what has been
// introduced so far (week 1), plus the extras on Sundays and later weeks. ---
function hazardUnlocked(type) { return game.week > 1 || (CONFIG.DIFFICULTY.unlockDay[type] ?? 0) <= game.day; }
function hazardMix() {
  const D = CONFIG.DIFFICULTY, mix = {};
  for (const [k, w] of Object.entries(theme().obstacles)) if (hazardUnlocked(k)) mix[k] = w;
  if (game.week > 1 || game.day === 6) for (const [k, w] of Object.entries(D.extraHazards)) if (hazardUnlocked(k)) mix[k] = Math.max(mix[k] || 0, w);
  if (game.week === 1) for (const [k, d] of Object.entries(D.unlockDay)) if (d === game.day && k !== 'streetcar') mix[k] = Math.max(mix[k] || 0, D.introWeight);
  if (!theme().paved) delete mix.median, delete mix.traffic;   // boulevard pieces stay on the Plaza
  return mix;
}

// Spawns one hazard (or, from week 2, sometimes a combo of two) at z, but
// only if the bike can still get through: see pathOpen().
function spawnAhead() {
  const ahead = game.dist + view.bikeY + CONFIG.spawnMargin;
  const stop = game.routeEndZ - 120;
  while (game.nextObstacleZ < ahead && game.nextObstacleZ < stop) {
    const z = game.nextObstacleZ;
    if (!nearTrack(z)) {
      const tryGroup = (pattern) => {
        const n = game.obstacles.length;
        if (pattern) spawnPattern(z, pattern); else spawnObstacle(z);
        const added = game.obstacles.splice(n);
        // Never on the rails, on top of a vehicle, or so that every path is blocked.
        if (!added.length || !added.every((o) => !onTracks(o) && !overlapsVehicle(o))) return 0;
        if (!pathOpen(added)) { game.spawnLog.rejected++; return -1; }
        game.obstacles.push(...added);
        for (const o of added) { const k = hazardKey(o); game.spawnLog.spawned[k] = (game.spawnLog.spawned[k] || 0) + 1; }
        if (pattern) game.spawnLog.patterns++;
        return 1;
      };
      const pattern = Math.random() < game.plan.patternChance ? pickPattern() : null;
      if (tryGroup(pattern) < 0) { game.spawnLog.retried++; tryGroup(null); }   // blocked: one simpler try
    }
    game.nextObstacleZ += obstacleGap() * rand(0.75, 1.25);
  }
}
function hazardKey(o) { return o.pull ? 'pullout' : o.type; }
function pickPattern() {
  const ok = CONFIG.DIFFICULTY.patterns.filter(([a, b]) => game.mix[a] && game.mix[b]);
  return ok.length ? pick(ok) : null;
}
function spawnPattern(z, [a, b]) {
  const side = Math.random() < 0.5 ? -1 : 1;
  spawnObstacle(z, a, side);
  const gap = rand(game.plan.patternGap[0], game.plan.patternGap[1]) * speedFor(game.day, game.housesPassedToday);
  spawnObstacle(z + Math.max(CONFIG.obstacleGapFloor * 0.6, gap), b, -side);   // the second one on the other side
}

// Seconds between obstacles (DIFFICULTY), turned into road distance at today's speed.
function obstacleGap() {
  const D = CONFIG.DIFFICULTY;
  const secs = Math.max(D.minObstacleGap, game.plan.obstacleGap * Math.pow(D.obstacleGapPerLevel, game.level));
  return Math.max(CONFIG.obstacleGapFloor, secs * speedFor(game.day, game.housesPassedToday));
}

// --- Fairness: is there always a way through? ---
// Each hazard becomes the strip of road the bike's centre can't be in while
// it passes (moving ones where they will be when you get there). Sweeping up
// the road, the reachable part of the road grows by what you can steer in
// that distance and loses the blocked strips. If it ever runs out, the
// new spawn is refused.
function dangerRects(o) {
  const f = CONFIG.hitForgiveness, hx = (w) => (w / 2 + PLAYER.hw) * f + 3, hz = (h) => (h / 2 + PLAYER.hl) * f + 2;
  const sp = Math.max(80, speedFor(game.day, game.housesPassedToday));
  const ahead = Math.max(0, o.z - game.dist);
  const rect = (x0, x1, zc, half) => ({ x0, x1, z0: zc - half, z1: zc + half });
  switch (o.type) {
    case 'streetcar': return [];   // a timed crossing; nothing ever spawns near the rails
    case 'dog': case 'fan': {
      if (o.sit) return [];
      const t = o.active ? ahead / sp : o.lead;   // seconds it will have run when you reach it
      const xa = o.x + o.dir * o.speed * Math.max(0, t - 0.2), xb = o.x + o.dir * o.speed * (t + 0.2);
      return [rect(Math.min(xa, xb) - hx(o.w), Math.max(xa, xb) + hx(o.w), o.z, hz(o.h))];
    }
    case 'jogger': {   // runs toward you: you meet it further down the road
      const meet = o.z - CONFIG.joggerSpeed * ahead / (sp + CONFIG.joggerSpeed);
      return [rect(o.baseX - 10 - hx(o.w), o.baseX + 10 + hx(o.w), meet, hz(o.h) + 30)];
    }
    case 'skater': {   // rolls away from you while weaving
      const meet = o.z + CONFIG.skaterSpeed * ahead / Math.max(40, sp - CONFIG.skaterSpeed);
      const w = CONFIG.skaterWeave + hx(o.w);
      return [{ x0: o.baseX - w, x1: o.baseX + w, z0: o.z - hz(o.h), z1: meet + hz(o.h) + 30 }];
    }
    case 'traffic': {   // its whole trip up its lane until you pass it
      const trip = o.cruise * ahead / Math.max(20, sp - o.cruise);
      return [{ x0: o.x - hx(o.w), x1: o.x + hx(o.w), z0: o.z - hz(o.h), z1: o.z + trip + hz(o.h) }];
    }
    default: {
      const x = o.pull ? o.pull.to : o.x;   // a backing-out car: where it stops
      return [rect(x - hx(o.w), x + hx(o.w), o.z, hz(o.h))];
    }
  }
}
function pathOpen(added) {
  const lo = L.bikeMinX, hi = L.bikeMaxX, D = CONFIG.DIFFICULTY;
  const zs = added.map((o) => o.z), zA = Math.min(...zs) - 600, zB = Math.max(...zs) + 600;
  const rects = [];
  for (const o of game.obstacles.concat(added)) for (const r of dangerRects(o)) if (r.z1 > zA && r.z0 < zB) rects.push(r);
  if (!rects.length) return true;
  const sp = Math.max(80, speedFor(game.day, game.housesPassedToday)), STEP = 6, grow = D.fairSteerSpeed * STEP / sp;
  let reach = [[lo, hi]];
  for (let z = zA; z <= zB; z += STEP) {
    const next = [];
    for (const [a, b] of reach) {   // steer sideways, merging what overlaps
      const na = Math.max(lo, a - grow), nb = Math.min(hi, b + grow);
      if (next.length && na <= next[next.length - 1][1]) next[next.length - 1][1] = Math.max(next[next.length - 1][1], nb);
      else next.push([na, nb]);
    }
    reach = next;
    for (const r of rects) {
      if (z < r.z0 || z > r.z1) continue;
      const cut = [];
      for (const [a, b] of reach) {
        if (r.x1 <= a || r.x0 >= b) { cut.push([a, b]); continue; }
        if (r.x0 - a >= 1) cut.push([a, r.x0]);
        if (b - r.x1 >= 1) cut.push([r.x1, b]);
      }
      reach = cut;
    }
    if (!reach.length) return false;
  }
  return true;
}

function spawnObstacle(z, forceType, forceSide) {
  let type = forceType || weightedPick(game.mix);
  const side = forceSide || (Math.random() < 0.5 ? -1 : 1);
  if (type === 'pullout' && !spawnPullout(z, side)) type = 'car';   // no driveway nearby: a parked car instead
  switch (type) {
    case 'dog':
    case 'fan':   // Game Day fans dart across like dogs do
      game.obstacles.push({
        type, z, x: sideX(side, 118), dir: -side, w: type === 'fan' ? 16 : 26, h: type === 'fan' ? 12 : 14,
        active: false, anim: 0, sit: type === 'dog' && riderHas('dogWhisperer'),   // Dog Whisperer: sits on the sidewalk
        speed: rand(CONFIG.dogSpeedMin, CONFIG.dogSpeedMax),
        lead: rand(CONFIG.dogRunLeadMin, CONFIG.dogRunLeadMax),
      });
      break;
    case 'pothole':
      game.obstacles.push({ type, z, x: rand(L.bikeMinX + 4, L.bikeMaxX - 4), w: 30, h: 22 });
      break;
    case 'car':
      game.obstacles.push({ type, z, x: sideX(side, 152), w: 38, h: 72, color: pick(COLORS.cars) });
      break;
    case 'skater': {
      const x = rand(L.bikeMinX + 20, L.bikeMaxX - 20);
      game.obstacles.push({ type, z, x, baseX: x, phase: rand(0, Math.PI * 2), w: 18, h: 26 });
      break;
    }
    case 'cone':   // construction taper closing one side of the road
      for (let i = 0; i < 3; i++) {
        game.obstacles.push({ type, z: z + i * 22, x: sideX(side, L.streetX0 + 10 + i * 13), w: 12, h: 10 });
      }
      break;
    case 'jogger': {   // runs toward you
      const x = rand(L.bikeMinX + 8, L.bikeMaxX - 8);
      game.obstacles.push({ type, z: z + 200, x, baseX: x, phase: rand(0, Math.PI * 2), w: 14, h: 14, anim: 0 });
      break;
    }
    case 'traffic': {   // a car driving up the boulevard ahead of you (slower, so you catch up to it)
      const o = { type, z: z + 120, x: 0, w: 34, h: 66, color: pick(COLORS.cars), cruise: rand(CONFIG.trafficSpeedMin, CONFIG.trafficSpeedMax) };
      o.speed = o.cruise;
      // Its whole trip, until you pass it, must stay in a clear lane and end before the bonus course.
      const catchT = (o.z - game.dist) / Math.max(20, targetSpeed() - o.cruise);
      const tripEnd = o.z + o.h / 2 + o.cruise * catchT + CONFIG.trafficGap;
      if (tripEnd > game.routeEndZ + CONFIG.bonusGap - 60) break;
      const lane = shuffleLanes().find((x) => !laneBlocker(o, x, o.z - o.h / 2 - CONFIG.trafficGap, tripEnd));
      if (lane === undefined) break;   // every lane has something parked in it: no car this time
      o.x = lane;
      game.obstacles.push(o);
      break;
    }
    case 'median':   // planted island with a fountain in the middle of the road
      game.obstacles.push({ type, z, x: view.W / 2, w: 40, h: 90 });
      break;
  }
}
// A car backs out of a driveway near z (either side, nearest first) and stops
// in the curb lane, well before you get there. It flashes a "!" first.
function spawnPullout(z, side) {
  for (const s of [side, -side]) {
    const d = game.driveways.filter((dw) => dw.side === s && Math.abs((dw.z0 + dw.z1) / 2 - z) < 140)
      .sort((a, b) => Math.abs((a.z0 + a.z1) / 2 - z) - Math.abs((b.z0 + b.z1) / 2 - z))[0];
    if (!d) continue;
    game.obstacles.push({
      type: 'car', cross: true, z: (d.z0 + d.z1) / 2, x: sideX(s, 92), w: 70, h: 30, color: pick(COLORS.cars),
      pull: { to: sideX(s, 150), state: 'wait' },
    });
    return true;
  }
  return false;
}
function updatePullout(o, dt) {
  const tta = (o.z - game.dist) / Math.max(game.speed, 1);
  if (o.pull.state === 'wait' && tta < CONFIG.pulloutLead) { o.pull.state = 'move'; sfx.honk(); }
  if (o.pull.state === 'move') {
    const dir = Math.sign(o.pull.to - o.x), nx = o.x + dir * CONFIG.pulloutSpeed * dt;
    if ((nx - o.pull.to) * dir >= 0) { o.x = o.pull.to; o.pull.state = 'done'; } else o.x = nx;
  }
}

// ---------------------------------------------------------------------
// 7. UPDATE
// ---------------------------------------------------------------------
function update(dt) {
  if (game.state === 'cutscene') { updateCutscene(dt); return; }
  updateFx(dt);
  const banner = game.banners[0];
  if (banner && game.state === 'playing' && (banner.t -= dt) <= 0) game.banners.shift();

  if (game.state === 'crashed') {
    game.crashTimer -= dt;
    bike.spin += dt * 12;
    if (game.crashTimer <= 0) afterCrash();
    return;
  }
  if (game.state !== 'playing') return;
  if (tilt.cal) { tickTiltCalibration(dt); return; }   // world + all timers wait until "level" is measured

  // Slow-Mo: the world runs slower; steering, throwing and timers stay real-time.
  const realDt = dt;
  if (powerOn('slowmo')) dt *= CONFIG.slowmoScale;
  if (game.power && (game.power.t -= realDt) <= 0) game.power = null;
  game.eBoost = Math.max(0, (game.eBoost || 0) - realDt);

  game.time += dt;
  game.throwCooldown = Math.max(0, game.throwCooldown - realDt);
  if (game.throwCooldown <= 0 && game.queuedThrow) throwPaper(game.queuedThrow);   // tap made during the cooldown
  bike.invuln = Math.max(0, bike.invuln - dt);
  bike.wobble = Math.max(0, bike.wobble - dt);

  // Difficulty + forward motion
  const level = Math.floor(game.housesPassedToday / CONFIG.housesPerLevel);
  if (level > game.level) {
    game.level = level;
    popText('FASTER!', view.W / 2, game.dist + 200, COLORS.neutral, 22);
    sfx.faster();
  }
  game.speed = damp(game.speed, targetSpeed(), CONFIG.speedEase, dt);
  game.dist += game.speed * dt;
  if (game.tutorial) tutorialUpdate(dt);
  const stroke = Math.floor(game.dist / CONFIG.pedalStroke);
  if (stroke !== game.pedalPhase) { game.pedalPhase = stroke; if (bike.airT <= 0) sfx.pedalTick(game.speed); }

  // Steering
  const cruiser = hasModel('cruiser');
  if (tilt.enabled) {
    // Light smoothing: jitter is filtered as before, real moves are followed up to 3x faster.
    const fast = 1 + Math.min(2, Math.abs(tilt.raw - tilt.smooth) / CONFIG.tiltFastAngle);
    tilt.smooth = damp(tilt.smooth, tilt.raw, CONFIG.tiltSmoothing * fast * (cruiser ? CONFIG.cruiserTiltSmooth : 1), realDt);
  }
  const sens = riderHas('smoothRider') ? CONFIG.smoothSensitivity : 1;
  if (tiltActive()) input.steerTarget += tiltSteer() * sens * realDt;
  if (input.left) input.steerTarget -= CONFIG.keySteerSpeed * sens * realDt;
  if (input.right) input.steerTarget += CONFIG.keySteerSpeed * sens * realDt;
  const [minX, maxX] = bikeRange();
  input.steerTarget = clamp(input.steerTarget, minX, maxX);
  const prevX = bike.x;
  bike.x = damp(bike.x, input.steerTarget, CONFIG.steerSmoothing * (riderHas('smoothRider') ? CONFIG.smoothSteer : 1) * (cruiser ? CONFIG.cruiserSteer : 1), realDt);
  bike.vx = (bike.x - prevX) / realDt;
  spawnTrail(dt);

  // Ramps + jumping (airborne = immune to obstacles)
  if (bike.airT > 0) {
    bike.airT -= dt;
    if (bike.airT <= 0) {
      bike.airT = 0; bike.h = 0;
      burst(bike.x, game.dist, COLORS.sidewalk, 8, 70);
      sfx.land();
    } else {
      bike.h = Math.sin(Math.PI * (1 - bike.airT / (bike.airMax || CONFIG.jumpTime))) * (bike.airH || CONFIG.jumpHeight);
    }
  }
  for (const r of game.ramps) {
    if (!r.used && bike.airT <= 0 && overlapsBike(r, 0.8)) {
      r.used = true;
      achAdd('jumps');
      bike.airT = bike.airMax = CONFIG.jumpTime;
      bike.airH = CONFIG.jumpHeight;
      popText('AIR!', bike.x, game.dist + 60, COLORS.perfect, 22);
      sfx.boing();
    }
  }

  // Papers in flight
  for (const p of game.flying) updatePaper(p, dt);
  compact(game.flying, (p) => !p.done);

  // Obstacles
  spawnPowerups(dt);
  collectPowerups();

  for (const o of game.obstacles) {
    if (o.sit) continue;   // a sitting dog stays put on the sidewalk
    if ((o.type === 'pothole' || o.type === 'cone') && hasModel('bmx') && bike.airT <= 0 && bmxShouldHop(o)) {   // BMX: hop it
      bike.airT = bike.airMax = CONFIG.bmxHopTime;
      bike.airH = CONFIG.bmxHopHeight;
      sfx.boing();
    }
    if (o.type === 'dog' || o.type === 'fan') {
      if (!o.active && (o.z - game.dist) / game.speed < o.lead) { o.active = true; if (o.type === 'dog') sfx.bark(); }
      if (o.active) { o.x += o.dir * o.speed * dt; o.anim += dt * 16; }
    } else if (o.type === 'skater') {
      if (!crossingHold(o, CONFIG.skaterSpeed * dt) && !carAhead(o, CONFIG.skaterSpeed * dt)) o.z += CONFIG.skaterSpeed * dt;
      o.x = o.baseX + Math.sin(o.phase + game.time * CONFIG.skaterWeaveFreq) * CONFIG.skaterWeave;
    } else if (o.type === 'jogger') {
      if (!crossingHold(o, -CONFIG.joggerSpeed * dt)) o.z -= CONFIG.joggerSpeed * dt;
      o.anim += dt * 8;
      o.x = o.baseX + Math.sin(o.phase + game.time * 1.3) * 10;
    } else if (o.type === 'traffic') {
      updateTraffic(o, dt);
    } else if (o.pull) {
      updatePullout(o, dt);
    } else if (o.type === 'car' && !o.cross && !o.honked && o.z > game.dist &&
               (o.z - game.dist) / game.speed < CONFIG.honkLead && Math.abs(o.x - bike.x) < 60) {
      o.honked = true;   // honks as you come up on it
      sfx.honk();
    } else if (o.type === 'streetcar') {
      updateStreetcar(o, dt);
    }
    if (bike.airT <= 0 && bike.invuln <= 0 && overlapsBike(o, CONFIG.hitForgiveness)) { crash(o); return; }
  }

  announceHazards();

  if (isFirstDay() && !game.warnedObstacles && game.time >= CONFIG.graceTime) {
    game.warnedObstacles = true;
    popText('Watch the road!', view.W / 2, game.dist + 260, COLORS.perfect, 22);
  }

  updateSmoke(dt);

  // Houses we've ridden past (drives the speed-ups)
  for (const h of game.houses) {
    if (h.scenery || h.passed || h.z + h.len > game.dist) continue;
    h.passed = true;
    game.housesPassedToday++;
  }
  // MISSED only once a subscriber house is completely off the bottom of the
  // screen and no paper is still flying toward it (a missed subscriber just
  // means no points).
  for (const h of game.houses) {
    if (!h.sub || h.delivered || h.missed || !h.passed) continue;
    const st = HOUSE_STYLES[h.style], top = h.wallH + (st.roof === 'flat' || st.roof === 'terrace' ? 6 : st.roofH);
    const screenY = view.bikeY - (h.propZ1 - game.dist) - top * CONFIG.heightY;   // top of the house, on screen
    if (screenY < view.H) continue;
    if (game.flying.some((p) => p.side === h.side && p.z >= h.propZ0 && p.z <= h.propZ1)) continue;
    h.missed = true;
    popText('MISSED', sideX(h.side, 80), game.dist + view.bikeY - (view.H - 70), COLORS.neutral, 16);
    sfx.missed();
    breakCombo(sideX(h.side, 80), game.dist + view.bikeY - (view.H - 100));
  }

  if (debug.hitAreas) debugChecks();

  // Day phases
  if (game.phase === 'route' && game.dist > game.routeEndZ && !game.flying.length) finishRoute();   // let the last papers land first
  else if (game.phase === 'bonus' && game.dist > game.bonus.z1) finishBonus();
  else if (game.phase === 'outro' && (game.phaseTimer -= dt) <= 0) { showDaySummary(); return; }

  spawnAhead();
  despawnBehind();
}

// "NEW: ..." the first time each kind of hazard rolls onto the screen (saved).
const HAZARD_INTRO = {   // titles stay short ("NEW: " + 12 letters max) so the banner fits
  pothole: ['POTHOLES', 'STEER AROUND THEM'], car: ['PARKED CARS', 'PASS ON THE OPEN SIDE'],
  dog: ['DOGS', 'THEY DASH OUT AFTER THE !'], cone: ['CONES', 'ROADWORK CLOSES A LANE'],
  jogger: ['JOGGERS', 'RUNNING RIGHT AT YOU'], traffic: ['TRAFFIC', 'SLOWER CARS: PASS THEM'],
  median: ['FOUNTAINS', 'ISLANDS IN THE ROAD'], pullout: ['BACKING CARS', 'WATCH THE DRIVEWAYS'],
  skater: ['SKATERS', 'THEY WEAVE SIDE TO SIDE'], streetcar: ['STREETCAR', 'LISTEN FOR THE BELL'],
  fan: ['CROWDS', 'GAME DAY FANS DART ACROSS'],
};
function announceHazards() {
  if (game.phase !== 'route' || game.tutorial) return;
  for (const o of game.obstacles) {
    const k = hazardKey(o);
    if (!HAZARD_INTRO[k] || progress.hazardsSeen[k]) continue;
    const y = sy(o.z);
    if (y < view.H * 0.35 || y > view.bikeY) continue;   // well onto the screen (below the banner), still ahead of you
    progress.hazardsSeen[k] = 1;
    saveProgress();
    const [name, tip] = HAZARD_INTRO[k];
    pushBanner(`NEW: ${name}`, tip, COLORS.perfect, CONFIG.bannerTime);
  }
}

function updateStreetcar(o, dt) {
  const tta = (o.z - game.dist) / Math.max(game.speed, 1);
  if (!o.warned && tta < CONFIG.streetcarLead + CONFIG.streetcarWarn) {
    o.warned = true;
    sfx.streetcarBell();
    popText('DING DING!', view.W / 2, game.dist + 260, COLORS.perfect, 24);
  }
  if (!o.active && tta < CONFIG.streetcarLead) {
    o.active = true;
    o.vx = (o.arriveX - o.x) / CONFIG.streetcarLead;
    sfx.streetcarBell();
  }
  if (o.active) o.x += o.vx * dt;
}

// BBQ smoke: smokers/grills ahead sometimes puff a cloud that drifts across
// the road (and up it, so it lingers on screen).
function updateSmoke(dt) {
  const th = theme();
  if (th.smoke > 0 && game.smokes.length < CONFIG.smokeMax) {
    for (const d of game.decor) {
      if (d.type !== 'smoker' && d.type !== 'grill') continue;
      const ahead = d.z - game.dist;
      if (ahead > 120 && ahead < view.bikeY + 80 && Math.random() < th.smoke * dt) {
        game.smokes.push({
          x: d.x, z: d.z, vx: (d.x < view.W / 2 ? 1 : -1) * CONFIG.smokeDrift,
          life: CONFIG.smokeLife, max: CONFIG.smokeLife, seed: (Math.random() * 1e6) | 0,
        });
        break;
      }
    }
  }
  for (const s of game.smokes) {
    s.x += s.vx * dt;
    s.z += game.speed * CONFIG.smokeFollow * dt;
    s.life -= dt;
  }
  game.smokes = game.smokes.filter((s) => s.life > 0);
}
function finishRoute() {
  const s = game.stats;
  const missed = s.subs - s.deliveries, forgive = riderHas('luckyCharm') ? CONFIG.luckyMisses : 0;   // Lucky Charm
  s.perfect = s.subs > 0 && s.deliveries > 0 && missed <= forgive && s.subWindows === 0;
  s.lucky = s.perfect && missed > 0;
  game.phase = 'bonus';
  if (s.perfect) {
    progress.perfectDays = (progress.perfectDays || 0) + 1;
    saveProgress();
    achAdd('perfect');
    s.perfectBonus = s.routePoints * (CONFIG.perfectMultiplier - 1);
    game.score += s.perfectBonus;
    addCoins(CONFIG.coinsPerfectDay);
    pushBanner(s.lucky ? 'LUCKY PERFECT!' : 'PERFECT DELIVERY!', `DAY POINTS x${CONFIG.perfectMultiplier}  +${s.perfectBonus}`, COLORS.perfect, CONFIG.bannerTime + 0.6);
    celebrate();
    sfx.perfect();
  }
  pushBanner('BONUS COURSE!', 'HIT TARGETS · JUMP RAMPS', COLORS.good, CONFIG.bannerTime);
}

function finishBonus() {
  game.stats.bonusClean = game.bonus.clean;
  if (game.bonus.clean) achAdd('bonusClear');
  addCoins(CONFIG.coinsBonusFinish);
  if (game.bonus.clean) {
    addPoints(bonusPts(CONFIG.pointsBonusClear));
    popText(`+${bonusPts(CONFIG.pointsBonusClear)} COURSE CLEAR!`, view.W / 2, game.dist + 140, COLORS.perfect, 24);
    sfx.clear();
    celebrate();
  }
  game.phase = 'outro';
  game.phaseTimer = CONFIG.outroTime;
}

function celebrate() {
  game.flash = 0.4; game.flashColor = COLORS.perfect;
  const confetti = [COLORS.perfect, COLORS.good, COLORS.bad, COLORS.glass, '#ffffff'];
  for (let i = 0; i < 7; i++) {
    burst(rand(40, view.W - 40), game.dist + rand(60, view.bikeY), pick(confetti), 14, 160);
  }
}

function updateFx(dt) {
  game.shake = Math.max(0, game.shake - CONFIG.shakeDecay * dt);
  game.flash = Math.max(0, game.flash - dt);
  for (const p of game.particles) {
    p.x += p.vx * dt; p.z += p.vz * dt;
    p.vx *= 0.92; p.vz *= 0.92;
    p.vh -= 520 * dt;
    p.h = Math.max(0, p.h + p.vh * dt);
    p.life -= dt;
  }
  compact(game.particles, (p) => (p.life > 0 ? true : (particlePool.length < 300 && particlePool.push(p), false)));
  for (const p of game.pops) { p.y -= 38 * dt; p.life -= dt; }
  if (game.trailFx) updateTrailFx(dt);
  game.coinBump = Math.max(0, (game.coinBump || 0) - dt);
  compact(game.pops, (p) => p.life > 0);
  if (game.trails) { for (const tr of game.trails) tr.life -= dt; compact(game.trails, (tr) => tr.life > 0); }
}

// Houses are kept all day (only 20); everything else is dropped once behind.
// Remove items (in place, no new arrays) for which keep() is false.
function compact(arr, keep) {
  let j = 0;
  for (let i = 0; i < arr.length; i++) if (keep(arr[i])) arr[j++] = arr[i];
  arr.length = j;
  return arr;
}
function despawnBehind() {
  const limit = game.dist - (view.H - view.bikeY) - 120;
  compact(game.decor, (d) => d.z > limit);
  compact(game.obstacles, (o) => o.z + o.h > limit && (o.type === 'streetcar' || (o.x > -60 && o.x < view.W + 60)));
  compact(game.groundPapers, (p) => p.z > limit);
  compact(game.ramps, (r) => r.z + r.h > limit);
  compact(game.targets, (t) => t.z > limit);
  compact(game.houses, (h) => {   // long gone houses: drop them and recycle their cached images
    if (h.z + h.len > limit - 200 || (h.sub && !h.delivered && !h.missed)) return true;
    if (h._cache) releaseCanvas(h._cache.c);
    return false;
  });
}

// Debug mode only (triple-tap the score / H / ?debug=1): warn in the console
// when two vehicles overlap, something sits on an active streetcar crossing,
// or a decoration blocks a scoring target. Each problem is reported once.
function debugWarn(key, msg) {
  if (debug.warned.has(key)) return;
  debug.warned.add(key);
  debug.warnings++;
  console.warn('[Route Rush debug] ' + msg);
}
function debugChecks() {
  const obs = game.obstacles, tag = (o) => `${o.type}${o.cross ? '(cross)' : ''} @x${Math.round(o.x)} z${Math.round(o.z)}`;
  const touch = (a, b) => Math.abs(a.x - b.x) < (a.w + b.w) / 2 && Math.abs(a.z - b.z) < (a.h + b.h) / 2;
  for (const o of obs) if (o.dbg === undefined) o.dbg = debug.nextId = (debug.nextId || 0) + 1;
  for (let i = 0; i < obs.length; i++) {
    const a = obs[i];
    for (let j = i + 1; j < obs.length; j++) {
      const b = obs[j];
      if (a.cross || b.cross || a.type === 'streetcar' || b.type === 'streetcar') continue;
      const veh = a.type === 'traffic' || b.type === 'traffic' || (a.type === 'car' && b.type === 'car');
      if (veh && CAR_SOLID.has(a.type) && CAR_SOLID.has(b.type) && touch(a, b)) {
        debugWarn(`v${a.dbg}-${b.dbg}`, `vehicle overlap: ${tag(a)} and ${tag(b)} (${DAY_NAMES[game.day]})`);
      }
    }
    if (a.type === 'streetcar' && a.active && a.x + a.w / 2 > L.streetX0 - 20 && a.x - a.w / 2 < L.streetX1 + 20) {
      for (const o of obs) if (o !== a && o.type !== 'pothole' && touch(a, o)) debugWarn(`s${a.dbg}-${o.dbg}`, `on the streetcar crossing: ${tag(o)}`);
    }
  }
  if (debug.blockersDay !== `${game.week}-${game.day}`) {   // decorations vs targets: once per day
    debug.blockersDay = `${game.week}-${game.day}`;
    debug.blockers = [];
    const spots = scoringSpots();
    for (const d of game.decor) {
      const bx = propBox(d), t = spots.find((sp) => propBlocks(bx, sp));
      if (t) { debug.blockers.push(d); debugWarn(`p${DAY_NAMES[game.day]}${game.week}-${d.type}-${Math.round(d.z)}`, `${d.type} at z${Math.round(d.z)} blocks a ${t.kind} at z${Math.round(t.z)} (${DAY_NAMES[game.day]})`); }
    }
  }
}

function bmxShouldHop(o) {
  const gap = (o.z - o.h / 2) - (game.dist + PLAYER.hl);   // road between the front wheel and it
  return Math.abs(o.x - bike.x) < (o.w / 2 + PLAYER.hw) * CONFIG.hitForgiveness && gap < game.speed * CONFIG.bmxHopLead && gap > -o.h;
}

function overlapsBike(o, forgiveness) {
  return Math.abs(o.x - bike.x) < (o.w / 2 + PLAYER.hw) * forgiveness &&
         Math.abs(o.z - game.dist) < (o.h / 2 + PLAYER.hl) * forgiveness;
}

// --- Throwing ---
// A paper is a point travelling in left-side coordinates (lx shrinks as it
// flies outward) at a fixed height. It keeps flying until it hits something
// or leaves the screen; nothing is decided at throw time.
// A tap in the last throwBuffer seconds of the cooldown is remembered and
// thrown as soon as it ends (earlier double-taps are ignored, so a late
// buffered paper can't land somewhere you didn't aim).
function throwPaper(side) {
  if (game.state !== 'playing') return;
  if (game.throwCooldown > 0) {   // a tap just before the cooldown ends is thrown the moment it does
    if (game.throwCooldown <= CONFIG.throwBuffer) game.queuedThrow = side;
    return;
  }
  game.throwCooldown = CONFIG.throwCooldown * (riderHas('quickArm') ? CONFIG.quickArmCooldown : 1);
  game.queuedThrow = 0;
  sfx.throw();
  if (game.tutorial) game.tutorial.threw |= side < 0 ? 1 : 2;
  for (const sd of powerOn('storm') ? [side, -side] : [side]) {   // Paper Storm: both sides at once
    const x = bike.x + sd * 8;
    const p = {
      side: sd, lx: sd < 0 ? x : view.W - x, z: game.dist, vz: game.speed * CONFIG.paperCarry,
      h: CONFIG.throwHeight + bike.h, rot: 0, spin: sd * rand(14, 20), done: false, trail: [],
    };
    p.trail.push([p.lx, p.z]);
    game.flying.push(p);
  }
}

// Moves the paper in sub-steps of at most CONFIG.paperStep units and sweeps
// each step against every hitbox, so nothing is skipped at low frame rates.
function updatePaper(p, dt) {
  if (powerOn('magnet')) magnetPull(p);
  else if (game.phase !== 'route') targetAssist(p);
  p.rot += p.spin * dt;
  if (p.h > CONFIG.throwHeight) p.h = Math.max(CONFIG.throwHeight, p.h - 80 * dt);   // thrown mid-jump
  const dx = CONFIG.throwSpeed * (riderHas('quickArm') ? CONFIG.quickArmPaperSpeed : 1) * dt, dz = p.vz * dt;
  if (!p.near || Math.abs(p.nearZ - p.z) > 30) {   // houses this paper could reach (refreshed if it drifts)
    p.near = game.houses.filter((h) => h.side === p.side && p.z >= h.propZ0 - 90 && p.z <= h.propZ1 + 90);
    p.nearZ = p.z;
  }
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / CONFIG.paperStep));
  for (let i = 0; i < steps; i++) {
    const a = [p.lx, p.z];
    p.lx -= dx / steps;
    p.z += dz / steps;
    const hit = paperHit(p, a);
    if (hit) {
      p.lx = hit.lx; p.z = hit.z;
      if (debug.hitAreas) p.trail.push([p.lx, p.z]);
      applyPaperHit(p, hit);
      endPaper(p, hit.type);
      return;
    }
  }
  if (debug.hitAreas) p.trail.push([p.lx, p.z]);
  if (p.lx < CONFIG.paperMinLx) endPaper(p, 'miss');   // flew off the edge of the screen
}

// Keep the paper's path around briefly for the debug overlay.
function endPaper(p, outcome) {
  p.done = true;
  if (debug.hitAreas) game.trails.push({ side: p.side, pts: p.trail, outcome, life: CONFIG.debugTrailLife });
}

// Segment (a -> b) vs box [x0,x1] x [z0,z1] in left-side coords.
// Returns the entry fraction 0..1, or -1 if the segment misses the box.
function sweepBox(a, b, x0, x1, z0, z1) {
  let t0 = 0, t1 = 1;
  const d = [b[0] - a[0], b[1] - a[1]], lo = [x0, z0], hi = [x1, z1];
  for (let k = 0; k < 2; k++) {
    if (Math.abs(d[k]) < 1e-9) {
      if (a[k] < lo[k] || a[k] > hi[k]) return -1;
    } else {
      let ta = (lo[k] - a[k]) / d[k], tb = (hi[k] - a[k]) / d[k];
      if (ta > tb) [ta, tb] = [tb, ta];
      t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
      if (t0 > t1) return -1;
    }
  }
  return t0;
}

// What the paper runs into on this step (a -> current position), earliest
// first. Subscriber houses use tiered zones: at any spot along the street
// exactly one of mailbox > porch > window > property applies.
function paperHit(p, a) {
  const b = [p.lx, p.z];
  let hit = null;
  const test = (x0, x1, z0, z1, info) => {
    const t = sweepBox(a, b, x0, x1, z0, z1);
    if (t >= 0 && (!hit || t < hit.t)) hit = { t, lx: lerp(a[0], b[0], t), z: lerp(a[1], b[1], t), ...info };
  };
  const FAR = -1000;   // "from this line inward": a box reaching to the back of the lot
  for (const t of game.targets) {
    if (t.side === p.side && !t.hit) { const [x0, x1, z0, z1] = targetBox(t); test(x0, x1, z0, z1, { type: 'target', t }); }
  }
  for (const h of p.near || game.houses) {
    if (h.side !== p.side || p.z < h.propZ0 - 40 || p.z > h.propZ1 + 40) continue;
    if (h.filler) continue;   // Plaza decor buildings: papers aren't stopped by them
    if (h.scenery) { test(FAR, L.wallX, h.z, h.z + h.len, { type: 'thud', h }); continue; }
    if (h.sub) {
      const zone = subZoneAt(h, (a[1] + b[1]) / 2);
      if (zone) test(zone.x0, zone.x1, zone.z0, zone.z1, { type: zone.type, h, idx: zone.idx });
      continue;
    }
    // Non-subscribers: windows first (a paper over a window's hit area goes to the
    // window, past any yard prop), then props, mailbox, porch and walls.
    const zn = hitZones(h), wz = windowHitZones(h);
    const zlo = Math.min(a[1], b[1]), zhi = Math.max(a[1], b[1]);
    const overWindow = wz.some(([lo, hi], i) => !h.windows[i] && zhi >= lo && zlo <= hi);
    wz.forEach(([lo, hi], i) => { if (!h.windows[i]) test(FAR, L.wallX + 2, lo, hi, { type: 'wall', h, win: i }); });
    if (!overWindow) for (const pr of h.props) {
      if (!pr.knocked) test(pr.lx - pr.hw, pr.lx + pr.hw, pr.z - pr.hz - 3, pr.z + pr.hz + 3, { type: 'prop', h, pr });
    }
    test(zn.mailboxX[0], zn.mailboxX[1], zn.mailbox[0], zn.mailbox[1], { type: 'mailbox', h });
    test(FAR, L.stepsX, zn.porch[0], zn.porch[1], { type: 'porch', h });
    test(FAR, L.wallX, h.z, zn.porch[0], { type: 'wall', h });
    test(FAR, L.wallX, zn.porch[1], h.z + h.len, { type: 'wall', h });
  }
  return hit;
}

// The single delivery zone of a subscriber house at street position z
// (or null outside its property), with the box the paper must reach.
function subZoneAt(h, z) {
  const zn = hitZones(h), FAR = -1000;
  if (z < zn.property[0] || z > zn.property[1]) return null;
  if (z >= zn.mailbox[0] && z <= zn.mailbox[1]) {
    return { type: 'mailbox', x0: zn.mailboxX[0], x1: zn.mailboxX[1], z0: zn.mailbox[0], z1: zn.mailbox[1] };
  }
  if (z >= zn.porch[0] && z <= zn.porch[1]) return { type: 'porch', x0: FAR, x1: L.stepsX, z0: zn.porch[0], z1: zn.porch[1] };
  const idx = zn.windows.findIndex(([lo, hi]) => z >= lo && z <= hi);
  if (idx >= 0 && !h.windows[idx]) {
    return { type: 'window', idx, x0: FAR, x1: L.wallX + 2, z0: zn.windows[idx][0], z1: zn.windows[idx][1] };
  }
  // Everything else on the lot: the house front, or the lawn / walkway / driveway.
  const onHouse = z >= h.z && z <= h.z + h.len;
  const front = onHouse ? L.wallX : CONFIG.propertyLandLx;
  const [z0, z1] = onHouse ? [h.z, h.z + h.len] : z < h.z ? [zn.property[0], h.z] : [h.z + h.len, zn.property[1]];
  return { type: 'property', x0: FAR, x1: front, z0, z1 };
}

function applyPaperHit(p, hit) {
  const x = sideX(p.side, hit.lx), z = hit.z, h = hit.h, s = game.stats;
  switch (hit.type) {
    case 'target':
      hit.t.hit = true;
      s.targets++;
      achAdd('targets');
      sfx.ping();
      popText(`+${addPoints(bonusPts(CONFIG.pointsBonusTarget))} TARGET!`, x, z, COLORS.perfect, 24);
      burst(x, z, { fountain: COLORS.waterLight, smoker: COLORS.smoke, newsstand: COLORS.paper }[hit.t.kind] || COLORS.bad, 12, 130);
      burst(x, z, '#ffffff', 8, 110);
      dropPaper(p, hit.lx + 6);
      break;

    case 'thud':
      burst(x, z, '#d9d3c3', 5, 50);
      dropPaper(p, L.wallX + 8);
      break;

    case 'prop':   // non-subscriber yard stuff
      hit.pr.knocked = true;
      h._cache = null;
      burst(x, z, hit.pr.type === 'trash' ? pick(COLORS.garbage) : COLORS.fence, 10, 120);
      s.props++;
      sfx.clatter();
      addPoints(CONFIG.pointsProp);
      popText(`+${CONFIG.pointsProp} BAM!`, x, z, COLORS.good, 22);
      dropPaper(p, hit.lx + 4);
      break;

    case 'mailbox':
      if (h.sub) { if (deliverTo(h, 'mailbox', x, z)) return; }   // it's in the mailbox: nothing left on the lawn
      else popText('THUNK', x, z, COLORS.neutral, 14);
      dropPaper(p, hit.lx + 4);
      break;

    case 'porch':
      if (h.sub) deliverTo(h, 'porch', x, z);
      else { const idx = nearestWindow(h, z); if (idx >= 0) breakWindow(h, idx, x, z); }   // non-subscriber front: nearest window
      dropPaper(p, L.porchX1 - 6);
      break;

    case 'property':
      deliverTo(h, 'property', x, z);
      dropPaper(p, hit.lx + 2);
      break;

    case 'window':   // subscriber window: breaks, no points, no Perfect Day today
      breakWindow(h, hit.idx, x, z);
      dropPaper(p, L.wallX + 8);
      break;

    case 'wall': {   // non-subscriber front: any hit breaks the nearest window (+points)
      const idx = hit.win !== undefined ? hit.win : nearestWindow(h, z);
      if (idx >= 0 && !h.windows[idx]) breakWindow(h, idx, x, z);
      dropPaper(p, L.wallX + 8);
      break;
    }
  }
}

const DELIVERY = {
  mailbox: { points: () => CONFIG.pointsMailbox, label: 'MAILBOX!', color: COLORS.perfect, size: 26 },
  porch: { points: () => CONFIG.pointsPorch, label: 'PORCH!', color: COLORS.good, size: 24 },
  property: { points: () => CONFIG.pointsProperty, label: 'DELIVERED', color: COLORS.neutral, size: 20 },
};

// Returns true if this paper delivered (first paper to the house only).
function deliverTo(h, kind, x, z) {
  if (h.delivered) { popText('GOT ONE ALREADY', x, z, COLORS.neutral, 14); return false; }
  const d = DELIVERY[kind];
  deliver(h);
  const mult = comboMult(), pts = Math.round(d.points() * mult / 10) * 10;
  addPoints(pts);
  addCoins({ mailbox: CONFIG.coinsMailbox, porch: CONFIG.coinsPorch, property: CONFIG.coinsProperty }[kind]);
  sfx[kind](game.combo++);   // success blip climbs with each delivery in a row
  achBest('streak', game.combo);
  popText(`+${pts} ${d.label}`, x, z, d.color, d.size);
  const king = riderHas('comboKing');
  if (king && game.combo % CONFIG.comboKingStep === 0) game.comboShield = CONFIG.comboKingForgive;
  if (comboMult() > mult) popText(`COMBO x${comboMult().toFixed(1)}`, x, z + 34, COLORS.perfect, 16);
  burst(x, z, d.color, CONFIG.particleCount + (kind === 'mailbox' ? 6 : 0), kind === 'mailbox' ? 150 : 110);
  if (kind === 'mailbox') {
    game.stats.mailbox++;
    achAdd('mailboxes');
    progress.mailboxes = (progress.mailboxes || 0) + 1;
    saveProgress();
    game.shake = Math.max(game.shake, CONFIG.shakeMailbox);
  }
  return true;
}

function breakWindow(h, idx, x, z) {
  const s = game.stats;
  h.windows[idx] = true;
  s.windows++;
  sfx.glass();
  burst(x, z, COLORS.glass, CONFIG.particleCount + 6, 170);
  burst(x, z, '#ffffff', 6, 140);
  game.shake = Math.max(game.shake, CONFIG.shakeWindow);
  if (h.sub) {
    s.subWindows++;
    breakCombo(x, z + 30);
    popText('OOPS! SUBSCRIBER', x, z, COLORS.bad, 20);
    game.flash = 0.3; game.flashColor = COLORS.bad;
  } else {
    achAdd('windows');
    addPoints(CONFIG.pointsVandalWindow);
    popText(`+${CONFIG.pointsVandalWindow} CRASH!`, x, z, COLORS.glass, 22);
  }
}

// Where a house's hit areas are: along the street (z) and, for the mailbox,
// across it (lx). Used by hit detection, window drawing and the debug
// overlay so they always agree.
function hitZones(h) {
  const key = riderHas('sureShot') ? 2 : 1;   // the only thing that changes them
  if (h._zn && h._znKey === key) return h._zn;
  h._znKey = key;
  return (h._zn = hitZonesRaw(h));
}
function hitZonesRaw(h) {
  const cz = h.z + h.len / 2;
  const porch = CONFIG.porchHitHalf + CONFIG.paperHalf;   // door/porch/steps (paper touching it counts)
  const winNear = porch + CONFIG.windowGap, winFar = Math.max(winNear + 12, h.len / 2 - 6);   // always two street-facing windows
  const mb = riderHas('sureShot') ? CONFIG.sureShotMailbox : 1;   // Sure Shot: bigger mailbox target
  return {
    cz,
    porch: [cz - porch, cz + porch],
    mailbox: [h.mailZ - CONFIG.mailboxHitHalf * mb, h.mailZ + CONFIG.mailboxHitHalf * mb],
    mailboxX: [L.mailboxX - CONFIG.mailboxHitHalfX * mb, L.mailboxX + CONFIG.mailboxHitHalfX * mb],
    windows: winFar > winNear ? [[cz - winFar, cz - winNear], [cz + winNear, cz + winFar]] : [],
    property: [h.propZ0, h.propZ1],
  };
}

// Points multiplier from deliveries in a row. Combo King builds it faster,
// to a higher cap, and a streak survives a miss.
function comboMult() {
  const king = riderHas('comboKing');
  const step = king ? CONFIG.comboKingStep : CONFIG.comboStep, cap = king ? CONFIG.comboKingMax : CONFIG.comboMax;
  return Math.min(cap, 1 + Math.floor(game.combo / step) * CONFIG.comboBonus);
}
function breakCombo(x, z) {
  if (riderHas('comboKing') && game.combo > 0 && game.comboShield > 0) {
    game.comboShield--;
    popText('STREAK SAVED', x, z, COLORS.perfect, 14);
    return;
  }
  game.combo = 0;
}

// Non-subscriber windows are easy targets: the hit area is WINDOW_HITBOX_SCALE
// times the drawn window (centred, kept off the porch and the house ends).
function windowHitZones(h) {
  if (h._wz && h._wzOf === hitZones(h)) return h._wz;
  h._wzOf = hitZones(h);
  return (h._wz = windowHitZonesRaw(h));
}
function windowHitZonesRaw(h) {
  const zn = hitZones(h), k = CONFIG.WINDOW_HITBOX_SCALE;
  return zn.windows.map(([lo, hi]) => {
    const len = (hi - lo) * k, before = (lo + hi) / 2 < zn.cz;
    // grow it, sliding away from the porch if needed, and keep it on the house
    let a = (lo + hi) / 2 - len / 2, b = a + len;
    if (before && b > zn.porch[0]) { a -= b - zn.porch[0]; b = zn.porch[0]; }
    if (!before && a < zn.porch[1]) { b += zn.porch[1] - a; a = zn.porch[1]; }
    return [Math.max(h.z, a), Math.min(h.z + h.len, b)];
  });
}
// The unbroken window nearest to z (null when they're all broken).
function nearestWindow(h, z) {
  let best = -1, bd = Infinity;
  hitZones(h).windows.forEach(([lo, hi], i) => {
    if (h.windows[i]) return;
    const d = Math.abs((lo + hi) / 2 - z);
    if (d < bd) { bd = d; best = i; }
  });
  return best;
}

function canDeliver(h) { return h.sub && !h.delivered; }
function deliver(h) { h.delivered = true; game.stats.deliveries++; game.totalDelivered++; achAdd('deliveries'); }
function dropPaper(p, lx) {
  if (game.groundPapers.length >= CONFIG.maxGroundPapers) game.groundPapers.shift();   // oldest goes
  game.groundPapers.push({ x: sideX(p.side, lx), z: p.z, rot: p.rot });
}

function bonusPts(n) { return riderHas('hustler') ? Math.round(n * CONFIG.hustlerBonus) : n; }   // Hustler

function addPoints(n) {   // returns what was actually added
  const mult = (hasModel('road') ? CONFIG.roadBikePoints : 1) * (powerOn('double') ? 2 : 1);
  if (mult !== 1) n = Math.round(Math.round(n * mult) / 10) * 10;
  game.score += n;
  if (game.phase === 'route') game.stats.routePoints += n;
  else game.stats.bonusPoints += n;
  return n;
}

// --- Effects ---
const particlePool = [];
function burst(x, z, color, n, speed) {
  if (!gfxHigh()) return;   // low quality: no particles
  n = Math.min(n, CONFIG.maxParticles - game.particles.length);
  for (let i = 0; i < n; i++) {
    const a = rand(0, Math.PI * 2), s = rand(0.3, 1) * speed;
    const life = rand(0.35, 0.7);
    const p = particlePool.pop() || {};   // reuse dead particles: no garbage-collection hiccups
    p.x = x; p.z = z; p.h = 4; p.vx = Math.cos(a) * s; p.vz = Math.sin(a) * s; p.vh = rand(60, 170);
    p.life = life; p.max = life; p.color = color; p.size = rand(2, 4.5);
    game.particles.push(p);
  }
}

// Pop text lives in screen space so it stays readable while the world scrolls.
function popText(text, x, z, color, size) {
  if (game.pops.length >= CONFIG.maxPops) game.pops.shift();
  game.pops.push({ text, x: clamp(x, 110, view.W - 110), y: sy(z), color, size, life: CONFIG.popLife, max: CONFIG.popLife });
}


// ---------------------------------------------------------------------
// 8. RENDER
// The world is drawn into a small offscreen pixel buffer (1 buffer pixel =
// 1 art pixel = CONFIG.pixelSize logical units), then scaled up with no
// smoothing so it stays crisp on any screen. HUD text is drawn on top at
// full resolution.
//
// Fake 3D: the ground is top-down. Anything with height h is projected up
// the screen (h * heightY) and leans away from the centre line
// (h * perspX), like a camera floating above the middle of the street.
// proj(x, z, h) does that. Walls, roofs and boxes are flat polygons filled
// one pixel row at a time (fillPoly), so every edge is a hard pixel edge.
//
// Sprites are tiny ASCII pixel-art grids (SPRITE_ART) baked to canvases at
// startup. To use real art later, put a loaded Image in SPR under the same
// name (1 image pixel = 1 art pixel); drawSprite() doesn't care.
// ---------------------------------------------------------------------
const FONT = '"Press Start 2P", ui-monospace, Menlo, monospace';

const PAL = {
  k: '#1a1c2c',                 // outline
  w: '#2b2b35',                 // tires
  g: '#a7b0ba',                 // handlebar
  s: '#f2c8a0',                 // skin
  c: '#2d3a4a',                 // cap
  o: '#ff8c42', O: '#d0662a',   // shirt
  y: '#d8b06a', Y: '#a37e44',   // paper bag
  n: '#34495e',                 // shorts / jeans
  d: '#b0713f', D: '#7a4a28',   // dog
  h: '#6b4226',                 // hair
  p: '#9b5de5', P: '#6f3fb0',   // skater shirt
  m: '#f15bb5',                 // skateboard
  e: '#f7f4ea', E: '#d9d1bd', r: '#d64545',   // newspaper
  a: '#ffd23f',                 // gold
  f: '#ff7eb6', F: '#d9548f',   // flamingo
  b: '#3a7bd5',                 // gnome coat
  t: '#2ec4b6',                 // jogger top
};

const RIDER_TOP = [
  '.....kk.....',
  '.....ww.....',
  '.kgggwwgggk.',
  '.ss..ww..ss.',
  '..s.kkkk.s..',
  '..skccccks..',
  '..okccccko..',
  '.oooOssOooo.',
  '.yooooooooy.',
  'yyOooooooOyy',
  'yyOooooooOyy',
  'yYOOooooOOYy',
  '.Y.OOooOO.Y.',
  '....knnk....',
  '...nnkknn...',
];
const RIDER_BOTTOM = ['....kwwk....', '....kwwk....', '.....kk.....'];

const SPRITE_ART = {
  riderA: [...RIDER_TOP, '...s.ww.....', '...k.ww.s...', '.....ww.k...', ...RIDER_BOTTOM],
  riderB: [...RIDER_TOP, '.....ww.s...', '...s.ww.k...', '...k.ww.....', ...RIDER_BOTTOM],
  dogSit: [
    '.......dk.',
    '......ddkd',
    '......ddd.',
    'k....dddd.',
    '.k..ddDdd.',
    '..dddDDdd.',
    '..DDD.Dd..',
  ],
  dogA: [
    '.........dk...',
    'k........ddkd.',
    '.k.ddddddddddk',
    '..ddddddddddd.',
    '..dDDDDDDDd...',
    '..D.D....D.D..',
    '..D.D....D.D..',
  ],
  dogB: [
    '.........dk...',
    '.k.......ddkd.',
    'k..ddddddddddk',
    '..ddddddddddd.',
    '..dDDDDDDDd...',
    '.D...D..D...D.',
    'D.....DD.....D',
  ],
  skater: [
    '....kkk....',
    '...khhhk...',
    '....hhh....',
    'sspppppppss',
    's..ppppp..s',
    '...ppppp...',
    '...PPPPP...',
    '...nn.nn...',
    '...nn.nn...',
    '...kk.kk...',
    '..mmmmmmm..',
    '..wmmmmmw..',
  ],
  paper: [
    '.kkkkk.',
    'keereek',
    '.kkkkk.',
  ],
  arrow: [
    'kkkkkkk',
    'kaaaaak',
    '.kaaak.',
    '..kak..',
    '...k...',
  ],
  bang: ['kkk', 'kak', 'kak', 'kak', 'kkk', 'kak', 'kkk'],
  flamingo: [
    '...ff.',
    '...fkk',
    '...f..',
    '...f..',
    '..f...',
    '.ffff.',
    'fffFF.',
    '.fFF..',
    '..k...',
    '..k...',
    '..k...',
    '.kk...',
  ],
  gnome: [
    '..r..',
    '.rrr.',
    '.rrr.',
    'rrrrr',
    '.sks.',
    'eeeee',
    '.eee.',
    'bbebb',
    '.k.k.',
  ],
  cone: [
    '...k...',
    '..kok..',
    '..kek..',
    '.koook.',
    '.keeek.',
    'koooook',
    'kkkkkkk',
  ],
  joggerA: [
    '...hhh...',
    '..hsssh..',
    '...sss...',
    '..ttttt..',
    '.sttttts.',
    's.ttttt.s',
    '...ttt...',
    '...nnn...',
    '..nn.nn..',
    '..s...s..',
    '..s...s..',
    '..e...e..',
  ],
  joggerB: [
    '...hhh...',
    '..hsssh..',
    '...sss...',
    '..ttttt..',
    '.sttttts.',
    '.sttttts.',
    '...ttt...',
    '...nnn...',
    '...n.n...',
    '...s.s...',
    '..s...s..',
    '.e.....e.',
  ],
  fanA: [
    '....aaa...',
    '...aaaaa..',
    '....sss...',
    '....ssk...',
    '...rrrr...',
    '..srrrrs..',
    '.s.rrrr.s.',
    '...rrrr...',
    '...nnnn...',
    '..nn..nn..',
    '.nn....nn.',
    'kk......kk',
  ],
  fanB: [
    '....aaa...',
    '...aaaaa..',
    '....sss...',
    '....ssk...',
    '...rrrr...',
    '..srrrrs..',
    '..srrrrs..',
    '...rrrr...',
    '...nnnn...',
    '...nnn....',
    '...n.nn...',
    '..kk..kk..',
  ],
  crowd: [
    '.hhh.',
    '.sss.',
    '.rrr.',
    'srrrs',
    '.rrr.',
    '.n.n.',
    '.n.n.',
    '.k.k.',
  ],
  marker: [
    '..kkkkkkk..',
    '.kaaaaaaak.',
    'kaaaaaaaaak',
    'kaakkkkkaak',
    'kaakerekaak',
    'kaakkkkkaak',
    'kaaaaaaaaak',
    '.kaaaaaaak.',
    '..kkaaakk..',
    '....kak....',
    '.....k.....',
  ],
  heart: [
    '.kk.kk.',
    'krrkrrk',
    'krrrrrk',
    '.krrrk.',
    '..krk..',
    '...k...',
  ],
};

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}
function spriteFromFn(w, h, fn) {
  const c = makeCanvas(w, h), g = c.getContext('2d');
  fn((x, y, col) => { g.fillStyle = col; g.fillRect(x, y, 1, 1); });
  return c;
}
function spriteFromArt(rows, pal = PAL) {
  const w = Math.max(...rows.map((r) => r.length));
  return spriteFromFn(w, rows.length, (px) => {
    rows.forEach((row, y) => { for (let x = 0; x < row.length; x++) if (pal[row[x]]) px(x, y, pal[row[x]]); });
  });
}
function flipped(src) {
  const c = makeCanvas(src.width, src.height), g = c.getContext('2d');
  g.translate(src.width, 0); g.scale(-1, 1); g.drawImage(src, 0, 0);
  return c;
}
// Round blob shapes (trees, bushes) with an outline and top-left light.
function makeBlob(w, h, blobs, colors, trunk) {
  const inside = (x, y) => blobs.some(([cx, cy, r]) => (x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= r * r);
  return spriteFromFn(w, h, (px) => {
    if (trunk) {
      for (let y = trunk.y0; y < h; y++) for (let x = trunk.x0; x < trunk.x1; x++) {
        px(x, y, x === trunk.x0 || x === trunk.x1 - 1 ? '#4a2f1d' : '#6e4a2e');
      }
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (!inside(x, y)) continue;
      const edge = !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1);
      const light = -(x - w / 2) * 0.5 - (y - h * 0.35) * 0.6;
      let col = colors.mid;
      if (light > 3) col = (x + y) % 2 ? colors.hi : colors.mid;
      if (light > 5) col = colors.hi;
      else if (light < -4) col = colors.lo;
      px(x, y, edge ? colors.edge : col);
    }
  });
}
function makePothole() {
  return spriteFromFn(16, 11, (px) => {
    for (let y = 0; y < 11; y++) for (let x = 0; x < 16; x++) {
      const d = ((x + 0.5 - 8) / 8) ** 2 + ((y + 0.5 - 5.5) / 5.5) ** 2;
      if (d > 1) continue;
      if (d > 0.6) px(x, y, y > 5 ? '#7a7d84' : '#55585f');
      else px(x, y, y < 5 ? '#141519' : '#25272d');
    }
  });
}
// Bullseye on a post (bonus course).
function makeTarget() {
  return spriteFromFn(13, 20, (px) => {
    for (let y = 12; y < 20; y++) { px(5, y, '#4a2f1d'); px(6, y, '#6e4a2e'); px(7, y, '#4a2f1d'); }
    for (let y = 0; y < 13; y++) for (let x = 0; x < 13; x++) {
      const d = Math.hypot(x + 0.5 - 6.5, y + 0.5 - 6.5);
      if (d > 6.5) continue;
      px(x, y, d > 5.6 ? PAL.k : d > 4.2 ? PAL.r : d > 2.8 ? '#ffffff' : d > 1.4 ? PAL.r : '#ffffff');
    }
  });
}
function makeShadow(w, h) {
  return spriteFromFn(w, h, (px) => {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (((x + 0.5 - w / 2) / (w / 2)) ** 2 + ((y + 0.5 - h / 2) / (h / 2)) ** 2 <= 1) px(x, y, 'rgba(0,0,0,0.28)');
    }
  });
}

const SPR = {};
for (const k in SPRITE_ART) SPR[k] = spriteFromArt(SPRITE_ART[k]);
SPR.dogA_L = flipped(SPR.dogA);
SPR.dogSit_L = flipped(SPR.dogSit);
SPR.dogB_L = flipped(SPR.dogB);
const LEAVES = { hi: '#6cbf4f', mid: '#4a9a3e', lo: '#2f6b2e', edge: '#1f4a22' };
// Big leafy oaks / maples, one sprite per canopy color (THEMES[].trees picks).
const LEAF_PALETTES = {
  green: LEAVES,
  orange: { hi: '#f2a24a', mid: '#e07a2e', lo: '#a8501f', edge: '#5e2c12' },
  red: { hi: '#e8664a', mid: '#c9452f', lo: '#8a2a1f', edge: '#4a1510' },
  gold: { hi: '#f5d76a', mid: '#e8b33a', lo: '#b07d22', edge: '#5e4212' },
};
const OAK_BLOBS = [[14, 11, 10], [7, 15, 7], [21, 15, 7], [10, 21, 7], [18, 21, 7]];
for (const k in LEAF_PALETTES) SPR['tree_' + k] = makeBlob(28, 38, OAK_BLOBS, LEAF_PALETTES[k], { x0: 12, x1: 16, y0: 25 });
SPR.fanA_L = flipped(SPR.fanA);
SPR.fanB_L = flipped(SPR.fanB);
SPR.crowdR = spriteFromArt(SPRITE_ART.crowd, { ...PAL, r: COLORS.flagRed });
SPR.crowdG = spriteFromArt(SPRITE_ART.crowd, { ...PAL, r: COLORS.flagGold, h: '#2b2b35' });
SPR.bush = makeBlob(14, 9, [[4, 5, 4], [9, 4, 5], [11, 6, 3]], LEAVES);
SPR.pothole = makePothole();
SPR.target = makeTarget();
SPR.marker = (() => {   // the subscriber marker, drawn at double size so it reads from far away
  const src = spriteFromArt(SPRITE_ART.marker), c = makeCanvas(src.width * 2, src.height * 2), g = c.getContext('2d');
  g.imageSmoothingEnabled = false;
  g.drawImage(src, 0, 0, c.width, c.height);
  return c;
})();
SPR.markerGlow = (() => {   // 1-pixel light halo around the marker
  const m = SPR.marker, w = m.width + 2, h = m.height + 2, src = m.getContext('2d').getImageData(0, 0, m.width, m.height).data;
  const on = (x, y) => x >= 0 && y >= 0 && x < m.width && y < m.height && src[(y * m.width + x) * 4 + 3] > 0;
  return spriteFromFn(w, h, (px) => {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (on(x - 1, y - 1)) continue;
      if (on(x - 2, y - 1) || on(x, y - 1) || on(x - 1, y - 2) || on(x - 1, y)) px(x, y, '#fff7d6');
    }
  });
})();
SPR.ring = spriteFromFn(13, 13, (px) => {   // bullseye with a bright outer edge
  for (let y = 0; y < 13; y++) for (let x = 0; x < 13; x++) {
    const d = Math.hypot(x + 0.5 - 6.5, y + 0.5 - 6.5);
    if (d <= 6.5) px(x, y, d > 5.7 ? '#fff7c2' : d > 4.9 ? PAL.k : d > 3.7 ? PAL.r : d > 2.4 ? '#ffffff' : PAL.r);
  }
});
SPR.shadowS = makeShadow(6, 2);
SPR.shadowM = makeShadow(14, 4);
SPR.shadowTree = makeShadow(24, 7);

// --- Buffer helpers (all positions in logical units) ---
function bx(x) { return x / CONFIG.pixelSize + PAD; }
function by(y) { return y / CONFIG.pixelSize + PAD; }

// ---------------------------------------------------------------------
// Render caches. The projection only slides the world up/down as the camera
// moves (x lean depends on x and height, not on the camera), so anything
// static is drawn ONCE into an offscreen canvas and then blitted with a
// single drawImage each frame: ground tiles, houses, lamps, planters, cars...
// ---------------------------------------------------------------------
// Draw `draw()` into a new canvas (full buffer width, `rows` tall) as if the camera were at camRef.
// Offscreen canvases are pooled by size and reused (creating canvases is slow).
const canvasPool = new Map();
function getCanvas(w, h) {
  const a = canvasPool.get(w * 4096 + h);
  if (a && a.length) {
    const c = a.pop(), g = c.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, w, h);
    return c;
  }
  return makeCanvas(w, h);
}
function releaseCanvas(c) {
  if (!c) return;
  const k = c.width * 4096 + c.height;
  let a = canvasPool.get(k);
  if (!a) canvasPool.set(k, a = []);
  if (a.length < 40) a.push(c);
}
// Only the columns between logical x xLo..xHi are kept (caches stay small).
function renderOffscreen(rows, camRef, draw, xLo = -PAD * CONFIG.pixelSize, xHi = view.W + PAD * CONFIG.pixelSize) {
  const ox = Math.max(0, Math.floor(bx(xLo))), w = Math.max(1, Math.min(buf.width, Math.ceil(bx(xHi))) - ox);
  const c = getCanvas(w, rows), g = c.getContext('2d');
  g.imageSmoothingEnabled = false;
  g.translate(-ox, 0);
  c.ox = ox;
  const savePix = pix, saveCam = view.camZ;
  pix = g; view.camZ = camRef;
  try { draw(); } finally { pix = savePix; view.camZ = saveCam; }
  return c;
}
// Camera position that puts world z = zLo on the bottom row of a `rows`-tall cache.
function camFor(rows, zLo) {
  const ps = CONFIG.pixelSize;
  return Math.round(((rows - 2 - PAD) * ps - view.bikeY + zLo) / ps) * ps;
}
function cacheRows(zLo, zHi, hMax) { return Math.ceil((zHi - zLo + hMax * CONFIG.heightY) / CONFIG.pixelSize) + 4; }
function blit(e, z = 0) {
  const y = Math.round((view.camZ - e.camRef - z) / CONFIG.pixelSize);
  if (y > buf.height || y + e.c.height < 0) return;   // off screen
  pix.drawImage(e.c, e.c.ox, y);
}
// Shared cache for identical things (drawn anchored at world z = 0, blitted at z).
const spriteCache = new Map();
function cachedAt(key, zLo, zHi, hMax, z, draw, xLo, xHi) {
  let e = spriteCache.get(key);
  if (!e || e.epoch !== renderEpoch) {
    const rows = cacheRows(zLo, zHi, hMax), camRef = camFor(rows, zLo);
    e = { c: renderOffscreen(rows, camRef, draw, xLo, xHi), camRef, epoch: renderEpoch };
    spriteCache.set(key, e);
    if (spriteCache.size > 500) {   // oldest out (its canvas goes back to the pool)
      const k0 = spriteCache.keys().next().value;
      releaseCanvas(spriteCache.get(k0).c);
      spriteCache.delete(k0);
    }
  }
  blit(e, z);
}

// World point -> logical screen point [x, y].
function proj(x, z, h) {
  return [x + (x - view.W / 2) * h * CONFIG.perspX, sy(z) - h * CONFIG.heightY];
}

const shadeCache = new Map();
// f < 1 darkens, f > 1 lightens toward white.
function shade(hex, f) {
  const key = hex + f;
  let c = shadeCache.get(key);
  if (!c) {
    const n = parseInt(hex.slice(1), 16);
    const ch = (v) => Math.round(clamp(f <= 1 ? v * f : v + (255 - v) * (f - 1), 0, 255));
    c = `rgb(${ch(n >> 16)},${ch((n >> 8) & 255)},${ch(n & 255)})`;
    shadeCache.set(key, c);
  }
  return c;
}

function hash(a, b) {
  let h = Math.imul(a, 374761393) ^ Math.imul(b + 1, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function rectL(x, y, w, h, color) {
  const x0 = Math.round(bx(x)), y0 = Math.round(by(y));
  pix.fillStyle = color;
  pix.fillRect(x0, y0, Math.max(1, Math.round(bx(x + w)) - x0), Math.max(1, Math.round(by(y + h)) - y0));
}

// Scanline fill of a convex polygon given as logical [x, y] points.
function fillPoly(pts, color) {
  const n = pts.length, xs = [], ys = [];
  let minY = Infinity, maxY = -Infinity;
  for (const p of pts) {
    const x = bx(p[0]), y = by(p[1]);
    xs.push(x); ys.push(y);
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const y0 = Math.max(0, Math.round(minY)), y1 = Math.min(pix.canvas.height, Math.round(maxY));
  if (y0 >= y1) return;
  pix.fillStyle = color;
  for (let y = y0; y < y1; y++) {
    const yc = y + 0.5;
    let l = Infinity, r = -Infinity;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const ya = ys[j], yb = ys[i];
      if ((ya <= yc && yb > yc) || (yb <= yc && ya > yc)) {
        const x = xs[j] + (yc - ya) / (yb - ya) * (xs[i] - xs[j]);
        if (x < l) l = x;
        if (x > r) r = x;
      }
    }
    const a = Math.round(l), c = Math.round(r);
    if (c > a) pix.fillRect(a, y, c - a, 1);
  }
}
function poly3(pts, color) { fillPoly(pts.map((p) => proj(p[0], p[1], p[2])), color); }

// 1-pixel line between logical screen points.
function lineL(a, c, color) {
  let x0 = Math.round(bx(a[0])), y0 = Math.round(by(a[1]));
  const x1 = Math.round(bx(c[0])), y1 = Math.round(by(c[1]));
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
  const stepX = x0 < x1 ? 1 : -1, stepY = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  pix.fillStyle = color;
  for (let i = 0; i < 2000; i++) {
    pix.fillRect(x0, y0, 1, 1);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += stepX; }
    if (e2 <= dx) { err += dx; y0 += stepY; }
  }
}
function line3(a, c, color) { lineL(proj(a[0], a[1], a[2]), proj(c[0], c[1], c[2]), color); }

// Axis-aligned 3D box: draws the faces the camera can see.
function box3(x0, x1, z0, z1, h0, h1, color, topColor) {
  if (x0 > x1) [x0, x1] = [x1, x0];
  const cx = view.W / 2;
  if (x1 < cx) poly3([[x1, z0, h0], [x1, z1, h0], [x1, z1, h1], [x1, z0, h1]], shade(color, 0.8));
  else if (x0 > cx) poly3([[x0, z0, h0], [x0, z1, h0], [x0, z1, h1], [x0, z0, h1]], shade(color, 0.8));
  poly3([[x0, z0, h0], [x1, z0, h0], [x1, z0, h1], [x0, z0, h1]], shade(color, 0.65));
  poly3([[x0, z0, h1], [x1, z0, h1], [x1, z1, h1], [x0, z1, h1]], topColor || shade(color, 1.12));
}

function ellipsePts(x, z, rx, rz, n) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push([x + Math.cos(a) * rx, sy(z) + Math.sin(a) * rz]);
  }
  return pts;
}
// Dotted ground ellipse in the current fillStyle / globalAlpha.
function ringPixels(x, z, rx, rz) {
  for (const [px, py] of ellipsePts(x, z, rx, rz, 22)) pix.fillRect(Math.round(bx(px)), Math.round(by(py)), 1, 1);
}

// Sprite with its bottom-centre on logical point (x, y), optionally rotated.
const ROT_STEPS = 48;
const rotCache = new WeakMap();
function rotated(img, rot) {   // img turned by rot (snapped to 1/48 turn), drawn once and kept
  let m = rotCache.get(img);
  if (!m) rotCache.set(img, m = new Map());
  const k = ((Math.round(rot / (Math.PI * 2) * ROT_STEPS) % ROT_STEPS) + ROT_STEPS) % ROT_STEPS;
  let c = m.get(k);
  if (!c) {
    const d = Math.ceil(Math.hypot(img.width, img.height)) + 2;
    c = makeCanvas(d, d);
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = false;
    g.translate(d / 2, d / 2);
    g.rotate(k / ROT_STEPS * Math.PI * 2);
    g.drawImage(img, -(img.width >> 1), -(img.height >> 1));
    m.set(k, c);
  }
  return c;
}
function drawSprite(img, x, y, rot) {
  const px = Math.round(bx(x)), py = Math.round(by(y));
  if (!rot) { pix.drawImage(img, px - (img.width >> 1), py - img.height); return; }
  const c = rotated(img, rot);
  pix.drawImage(c, Math.round(px - c.width / 2), Math.round(py - img.height / 2 - c.height / 2));
}
function drawSpriteC(img, x, y, rot) { drawSprite(img, x, y + img.height * CONFIG.pixelSize / 2, rot); }


const drawList = { items: [], n: 0 };
function addDraw(k, fn, o) {
  let e = drawList.items[drawList.n];
  if (!e) drawList.items[drawList.n] = e = {};
  e.k = k; e.fn = fn; e.o = o;
  drawList.n++;
}
function render(now) {
  if (game.state === 'cutscene') { renderCutscene(now); return; }
  const t = now / 1000, ps = CONFIG.pixelSize;
  view.camZ = Math.round(game.dist / ps) * ps;   // snap the camera so static things don't shimmer

  // --- World into the pixel buffer ---
  drawGround();
  for (const o of game.obstacles) if (o.type === 'pothole') drawSpriteC(SPR.pothole, o.x, sy(o.z));
  for (const p of game.groundPapers) drawPaperAt(p.x, sy(p.z), p.rot);
  drawTrailFx(t);

  // Painter's order: far things first so near things overlap them. Only what
  // can be on screen goes in the list (entries are reused, no garbage).
  const zNear = view.camZ - (view.H - view.bikeY) - 140, zFar = view.camZ + view.bikeY + 260;
  drawList.n = 0;
  for (const h of game.houses) if (h.z + h.len > zNear - 100 && h.z < zFar) addDraw(h.z, drawHouse, h);
  for (const d of game.decor) if (d.z > zNear && d.z < zFar && (gfxHigh() || !d.optional)) addDraw(d.z, drawDecor, d);
  for (const o of game.obstacles) if (o.type !== 'pothole' && o.z + o.h > zNear && o.z - o.h < zFar) addDraw(o.z - o.h / 2, drawObstacle, o);
  for (const r of game.ramps) if (r.z > zNear && r.z < zFar) addDraw(r.z - r.h / 2, drawRamp, r);
  for (const tr of game.tracks) if (tr.z > zNear && tr.z < zFar) addDraw(tr.z - 12, drawCrossing, tr);
  addDraw(game.dist - PLAYER.hl, drawBike, null);
  for (const pu of game.powerups) addDraw(pu.z, drawPowerup, pu);
  const list = drawList.items, n = drawList.n;
  for (let i = 1; i < n; i++) {   // insertion sort: the list is nearly sorted frame to frame
    const e = list[i];
    let j = i - 1;
    while (j >= 0 && list[j].k < e.k) { list[j + 1] = list[j]; j--; }
    list[j + 1] = e;
  }
  for (let i = 0; i < n; i++) list[i].fn(list[i].o, t);

  drawLights(t);
  drawSmoke();
  // Scoring layer: always on top of the world (only papers, particles, pop
  // text and the HUD go over it).
  for (let i = game.targets.length - 1; i >= 0; i--) drawTarget(game.targets[i], t);   // far to near (targets are laid out near to far)
  for (const p of game.flying) drawFlyingPaper(p);
  drawTargetRings(t);
  drawSubMarkers(t);
  drawParticles();
  if (debug.hitAreas) drawHitAreas();

  // --- Scale the buffer up to the screen ---
  ctx.setTransform(1, 0, 0, 1, 0, 0);   // canvas is already logical size: no scaling here
  ctx.imageSmoothingEnabled = false;
  let shx = 0, shy = 0;
  if (game.shake > 0) {
    shx = clamp(Math.round(rand(-1, 1) * game.shake / ps), -PAD, PAD);
    shy = clamp(Math.round(rand(-1, 1) * game.shake / ps), -PAD, PAD);
  }
  ctx.drawImage(buf, PAD + shx, PAD + shy, view.W / ps, view.H / ps, 0, 0, view.W, view.H);

  // --- Crisp overlays ---
  ctx.save();
  ctx.beginPath(); ctx.rect(0, 0, view.W, view.H); ctx.clip();
  if (powerOn('slowmo')) { ctx.fillStyle = 'rgba(127,208,196,0.09)'; ctx.fillRect(0, 0, view.W, view.H); }
  drawPops();
  drawFlash();
  if (game.state !== 'title' && game.state !== 'menu') drawHUD();
  drawHint(t);
  drawTutorial(t);
  drawTiltCalibration();
  if (game.state === 'playing' || game.state === 'crashed') drawBanner();
  ctx.restore();
}

// Plaza ground: big cream tiles with an accent pattern everywhere off the
// street, and patterned brick sidewalks along the curb. No grass.
function drawPaving(G, ext, top, tall) {
  const ps = CONFIG.pixelSize;
  for (const side of [-1, 1]) {
    const xa = side < 0 ? -ext : view.W - L.sidewalkX0;   // lot side of the sidewalk
    const w = L.sidewalkX0 + ext;
    forEachWorldLine(16, (y, k) => {
      rectL(xa, y, w, ps, G.pavingJoint);
      for (let col = 0; col * 16 < w; col++) {
        const x = xa + col * 16;
        rectL(x, y - 16, ps, 16, G.pavingJoint);
        if ((col + k) % 4 === 0) rectL(x + 4, y - 12, 8, 8, G.pavingAccent);   // diamond-ish accent tiles
      }
    });
    const sx = side < 0 ? L.sidewalkX0 : sideX(1, L.sidewalkX1), sw = L.sidewalkX1 - L.sidewalkX0;
    rectL(sx, top, sw, tall, G.brick);
    forEachWorldLine(6, (y, k) => {   // running-bond bricks
      rectL(sx, y, sw, ps * 0.5, G.brickJoint);
      for (let x = sx + (k % 2) * 5; x < sx + sw; x += 10) rectL(x, y - 6, ps * 0.5, 6, G.brickJoint);
    });
    rectL(side < 0 ? L.sidewalkX0 : sideX(1, L.sidewalkX0) - ps, top, ps, tall, G.pavingJoint);   // edge band
  }
}

// Calls fn(y, k) for each line of a world-anchored repeating pattern.
function forEachWorldLine(period, fn) {
  const m = PAD * CONFIG.pixelSize + period;
  const zMin = view.camZ - (view.H - view.bikeY) - m;
  const zMax = view.camZ + view.bikeY + m;
  for (let k = Math.floor(zMin / period); k <= Math.ceil(zMax / period); k++) fn(sy(k * period), k);
}

// Ground: drawn in cached horizontal tiles (TILE art rows each), once per day.
const GROUND_TILE = 128;
const groundTiles = new Map();
function drawGround() {
  const ps = CONFIG.pixelSize, span = GROUND_TILE * ps;
  const zMin = view.camZ - (view.H - view.bikeY) - PAD * ps, zMax = view.camZ + view.bikeY + PAD * ps;
  const k0 = Math.floor(zMin / span), k1 = Math.floor(zMax / span);
  for (let k = k0; k <= k1; k++) {
    let tile = groundTiles.get(k);
    if (!tile || tile.epoch !== renderEpoch) {
      const camRef = (k + 1) * span - view.bikeY - PAD * ps;   // tile row 0 = world z (k+1)*span
      tile = { c: renderOffscreen(GROUND_TILE, camRef, drawGroundRaw), camRef, epoch: renderEpoch };
      groundTiles.set(k, tile);
    }
    blit(tile);
  }
  for (const [k, tile] of groundTiles) if (k < k0 - 1 || k > k1 + 3) { releaseCanvas(tile.c); groundTiles.delete(k); }
}
function drawGroundRaw() {
  const G = theme().ground, th = theme();
  const ps = CONFIG.pixelSize, ext = PAD * ps;
  const top = -ext, tall = view.H + ext * 2;
  pix.fillStyle = th.paved ? G.paving : G.grass;
  pix.fillRect(0, 0, pix.canvas.width, pix.canvas.height);
  if (th.paved) drawPaving(G, ext, top, tall);
  else {

  // Mowed lawn stripes, grass tufts, fallen leaves
  forEachWorldLine(80, (y) => {
    rectL(-ext, y - 40, L.sidewalkX0 + ext, 40, G.grassStripe);
    rectL(sideX(1, L.sidewalkX0), y - 40, L.sidewalkX0 + ext, 40, G.grassStripe);
  });
  forEachWorldLine(12, (y, k) => {
    for (const side of [-1, 1]) {
      for (let i = 0; i < 2; i++) {
        const x = sideX(side, -ext + hash(k * side, i) * (L.sidewalkX0 + ext - ps * 2));
        rectL(x, y, ps, ps, G.grassLight);
        rectL(x + ps, y + ps, ps, ps, G.grassDark);
      }
      for (let i = 0; i < 4; i++) {
        if (hash(k * side + 99, i) >= th.leaves) continue;
        const x = sideX(side, -ext + hash(k * side, i + 20) * (L.sidewalkX0 + ext - ps * 2));
        const c = th.leafColors[(hash(k, i + 50) * th.leafColors.length) | 0];
        rectL(x, y + 4, ps, ps, c);
        if (hash(k, i + 70) < 0.5) rectL(x + ps, y + 4, ps, ps, c);
      }
    }
  });
  }

  // Sidewalks (the Plaza draws its own brick ones)
  const sw = L.sidewalkX1 - L.sidewalkX0;
  if (!th.paved) for (const side of [-1, 1]) {
    const x0 = side < 0 ? L.sidewalkX0 : sideX(1, L.sidewalkX1);
    rectL(x0, top, sw, tall, G.sidewalk);
    forEachWorldLine(32, (y) => rectL(x0, y, sw, ps, G.sidewalkJoint));
  }

  // Driveways across the side yards, down to the curb
  for (const d of game.driveways) {
    const ya = sy(d.z1), yb = sy(d.z0);
    if (yb < -10 || ya > view.H + 10) continue;
    const xa = d.side < 0 ? 20 : view.W - L.streetX0;
    rectL(xa, ya, L.streetX0 - 20, yb - ya, '#c9c4b8');
    rectL(xa, ya, L.streetX0 - 20, ps, '#b1ab9d');
  }

  // Paved plazas (Plaza courtyards): a ring of brick around the fountain
  for (const p of game.pavedLots) {
    const ya = sy(p.z1), yb = sy(p.z0);
    if (yb < -10 || ya > view.H + 10) continue;
    const cx = sideX(p.side, 58), cz = (p.z0 + p.z1) / 2, r = Math.min(40, (p.z1 - p.z0) / 2 - 4);
    pix.fillStyle = G.brick || G.sidewalkJoint;
    ringPixels(cx, cz, r, r * 0.75);
    ringPixels(cx, cz, r - 1, r * 0.75 - 1);
    pix.fillStyle = G.pavingAccent || G.sidewalk;
    ringPixels(cx, cz, r - 6, r * 0.75 - 5);
  }

  // Street, speckles, curbs, centre dashes
  const stW = L.streetX1 - L.streetX0;
  rectL(L.streetX0, top, stW, tall, G.street);
  forEachWorldLine(8, (y, k) => {
    for (let i = 0; i < 2; i++) {
      rectL(L.streetX0 + 4 + hash(k, i + 7) * (stW - 8), y, ps, ps, i ? G.streetLight : G.streetDark);
    }
  });
  rectL(L.streetX0 - ps, top, ps, tall, G.curb);
  rectL(L.streetX0, top, ps, tall, G.streetDark);
  rectL(L.streetX1, top, ps, tall, G.curb);
  rectL(L.streetX1 - ps, top, ps, tall, G.streetDark);
  forEachWorldLine(64, (y) => rectL(view.W / 2 - ps, y - 32, ps * 2, 28, G.laneLine));
  if (th.crosswalks) {   // brick crosswalks across the boulevard
    forEachWorldLine(th.crosswalks, (y) => {
      rectL(L.streetX0, y - 24, stW, 24, COLORS.brickPave);
      for (let r = 0; r < 4; r++) {
        for (let x = L.streetX0 + (r % 2) * 6; x < L.streetX1; x += 12) rectL(x, y - 24 + r * 6, ps, 6, shade(COLORS.brickPave, 0.72));
        rectL(L.streetX0, y - 24 + r * 6, stW, ps * 0.5, shade(COLORS.brickPave, 0.72));
      }
      rectL(L.streetX0, y - 26, stW, ps, G.curb);
      rectL(L.streetX0, y, stW, ps, G.curb);
    });
  }

  // Streetcar tracks across the whole road
  for (const tr of game.tracks) {
    const y = sy(tr.z);
    if (y < -20 || y > view.H + 20) continue;
    for (let x = -ext; x < view.W + ext; x += 10) rectL(x, y - 9, 4, 18, COLORS.tie);
    rectL(-ext, y - 6, view.W + ext * 2, ps, COLORS.rail);
    rectL(-ext, y + 4, view.W + ext * 2, ps, COLORS.rail);
  }

  // Bonus course start / finish lines (checkered)
  for (const ln of game.lines) {
    const y = sy(ln.z);
    if (y < -20 || y > view.H + 20) continue;
    for (let i = 0; i < stW / 10; i++) {
      for (let j = 0; j < 2; j++) rectL(L.streetX0 + i * 10, y - j * 8, 10, 8, (i + j) % 2 ? '#ffffff' : PAL.k);
    }
  }
}

// Houses are described in left-side coordinates; X() mirrors them.
function drawHouse(h, t) {
  const st = HOUSE_STYLES[h.style];
  const rh = h.wallH + (st.roof === 'flat' || st.roof === 'terrace' ? 0 : st.roofH);
  if (sy(h.z) < -20 || sy(h.z + h.len) - (rh + 40) * CONFIG.heightY > view.H + 20) return;
  if (!h._cache || h._cache.epoch !== renderEpoch) bakeHouse(h);
  blit(h._cache);
  if (h.windows[0] || h.windows[1]) houseBrokenWindows(houseG(h, t));
  if (h.flags) houseFlagWave(houseG(h, t));
  if (!h.sub && !h.scenery) houseGlints(houseG(h, t));
  if (!h.scenery) drawMailbox(h, t);
}
// Bake the static house once (again only if a yard prop gets knocked over).
function bakeHouse(h) {
  if (h._cache) releaseCanvas(h._cache.c);
  const zLo = h.z - 16 - (h.spire ? (h.wallH + 70) * 0.7 : 0), zHi = h.z + h.len + 12;
  const st = HOUSE_STYLES[h.style], WH = h.wallH, rh = WH + (st.roof === 'flat' || st.roof === 'terrace' ? 0 : st.roofH);
  const hTop = Math.max(rh + 12, WH + 34, h.spire ? WH + SPIRE[h.spire] + 36 : 0, h.flags ? 50 : 0);   // tallest thing on it
  const rows = Math.ceil(cacheRows(zLo, zHi, hTop) / 16) * 16, camRef = camFor(rows, zLo);
  const xa = sideX(h.side, -PAD * CONFIG.pixelSize), xb = sideX(h.side, L.sidewalkX1 + 8);   // its own side of the street
  h._cache = { c: renderOffscreen(rows, camRef, () => drawHouseStatic(h), Math.min(xa, xb), Math.max(xa, xb)), camRef, epoch: renderEpoch };
}
// Spare time at the end of a frame: bake the next house about to scroll in,
// so it's ready before it's needed (at most one per frame).
function bakeAhead() {
  const zTop = view.camZ + view.bikeY, zMax = zTop + 520;
  let best = null;
  for (const h of game.houses) {
    if (h.z > zTop - 60 && h.z < zMax && (!h._cache || h._cache.epoch !== renderEpoch) && (!best || h.z < best.z)) best = h;
  }
  if (best) bakeHouse(best);
}
function houseG(h, t, fresh) {
  if (h._g && !fresh) { h._g.t = t; return h._g; }   // reuse: no per-frame allocations
  const st = HOUSE_STYLES[h.style];
  const z0 = h.z, z1 = h.z + h.len, WH = h.wallH;
  const rh = WH + (st.roof === 'flat' || st.roof === 'terrace' ? 0 : st.roofH);
  const X = (x) => sideX(h.side, x);
  const q = (pts, col) => poly3(pts.map(([x, z, hh]) => [X(x), z, hh]), col);
  const g = {
    h, st, t, z0, z1, WH, rh, cz: z0 + h.len / 2, X, q,
    l3: (a, c, col) => line3([X(a[0]), a[1], a[2]], [X(c[0]), c[1], c[2]], col),
    quadX: (x, za, zb, ha, hb, col) => q([[x, za, ha], [x, zb, ha], [x, zb, hb], [x, za, hb]], col),   // street-facing plane
    quadZ: (z, xa, xb, ha, hb, col) => q([[xa, z, ha], [xb, z, ha], [xb, z, hb], [xa, z, hb]], col),   // camera-facing plane
    box: (xa, xb, za, zb, ha, hb, col, top) => box3(X(xa), X(xb), za, zb, ha, hb, col, top),
  };
  if (!fresh) h._g = g;
  return g;
}
// Everything about a house that doesn't move (baked into its cache).
function drawHouseStatic(h) {
  const g = houseG(h, 0, true), st = g.st;
  g.baking = true;   // windows go in the cache unbroken
  houseGround(g);
  houseWalls(g);
  houseOpenings(g);
  if (st.roof === 'flat') flatRoof(g); else if (st.roof === 'terrace') terraceRoof(g); else gableRoof(g);
  if (st.porch === 'stoop' && theme().shopSigns) shopSign(g);
  if (h.spire) drawSpire(g);
  housePorch(g);
  if (h.flags) houseFlags(g);
  for (const p of h.props) drawProp(h, p);
}

function houseGround(g) {
  const { h, st, q, z0, z1, cz } = g;
  const G = theme().ground, hx0 = L.houseX0, wx = L.wallX;
  q([[hx0, z0 - 8, 0], [wx + 6, z0 - 8, 0], [wx + 6, z1 - 8, 0], [hx0, z1 - 8, 0]], COLORS.shadow);
  if (st.paved) {   // city lots: paved forecourt (the doorstep target is unchanged)
    q([[wx, z0, 0], [L.sidewalkX0, z0, 0], [L.sidewalkX0, z1, 0], [wx, z1, 0]], shade(G.paving || G.sidewalk, 0.95));
    for (let zz = z0 + 16; zz < z1; zz += 16) g.l3([wx, zz, 0], [L.sidewalkX0, zz, 0], G.pavingJoint || G.sidewalkJoint);
    if (theme().paved) {   // entry mat at the door
      q([[wx, cz - 9, 0], [wx + 12, cz - 9, 0], [wx + 12, cz + 9, 0], [wx, cz + 9, 0]], '#5a2a22');
      q([[wx + 1, cz - 7, 0], [wx + 10, cz - 7, 0], [wx + 10, cz + 7, 0], [wx + 1, cz + 7, 0]], h.sub ? '#b8322f' : '#8c4a32');
    }
  } else {
    q([[L.porchX1, cz - 6, 0], [L.sidewalkX0, cz - 6, 0], [L.sidewalkX0, cz + 6, 0], [L.porchX1, cz + 6, 0]], COLORS.path);
  }
  if (h.spire) drawSpireShadow(g);
  if (h.retaining) {   // limestone retaining wall along the front yard
    for (const [a, b] of [[z0 + 2, h.mailZ - 10], [h.mailZ + 10, cz - 9], [cz + 9, z1 - 2]]) {
      if (b - a < 6) continue;
      g.box(107, 111, a, b, 0, 7, COLORS.limestone, shade(COLORS.limestone, 1.15));
      for (let zz = a + 9; zz < b - 2; zz += 9) g.l3([111, zz, 0], [111, zz, 7], shade(COLORS.limestone, 0.78));
    }
  }
}

function houseWalls(g) {
  const { h, st, quadX, quadZ, z0, z1, WH } = g;
  const hx0 = L.houseX0, wx = L.wallX;
  const both = (col, ha, hb) => { quadZ(z0, hx0, wx, ha, hb, shade(col, 0.82)); quadX(wx, z0, z1, ha, hb, col); };
  if (st.finish === 'shirtwaist') {
    const lh = Math.round(WH * 0.45);
    both(h.lower, 0, lh);
    courses(g, 0, lh, h.lower, 7, true);
    both(h.wall, lh, WH);
    courses(g, lh, WH, h.wall, 4, false);
    quadX(wx, z0, z1, lh - 1, lh + 1, h.trim);
    quadZ(z0, hx0, wx, lh - 1, lh + 1, shade(h.trim, 0.85));
  } else {
    both(h.wall, 0, WH);
    if (st.finish === 'brick') courses(g, 0, WH, h.wall, 6, true);
    else if (st.finish === 'tudor') timbers(g);
    else if (st.finish === 'stucco') stucco(g);
  }
  quadX(wx, z0, z1, 0, 3, shade(st.finish === 'shirtwaist' ? h.lower : h.wall, 0.6));
}

// Brick / stone / siding coursing. Joints only on the big camera-facing wall;
// the narrow street wall gets every other course so it doesn't turn to stripes.
function courses(g, ha, hb, col, step, joints) {
  const { l3, z0, z1, h } = g;
  const hx0 = L.houseX0, wx = L.wallX;
  const line = shade(col, 0.74), lineS = shade(col, 0.62);
  let row = 0;
  for (let v = ha + step; v < hb - 1; v += step, row++) {
    l3([hx0, z0, v], [wx, z0, v], lineS);
    if (row % 2 === 0) l3([wx, z0, v], [wx, z1, v], line);
    if (!joints) continue;
    for (let u = hx0 + 4 + hash(h.seed + row, 1) * 8; u < wx - 2; u += 9 + hash(row, u | 0) * 4) {
      l3([u, z0, v - step], [u, z0, v], lineS);
    }
  }
}

function timbers(g) {
  const { h, quadX, quadZ, l3, z0, z1, WH } = g;
  const hx0 = L.houseX0, wx = L.wallX, tc = h.trim, mid = Math.round(WH * 0.5);
  for (let zz = z0 + 4; zz < z1 - 4; zz += 18) quadX(wx, zz, zz + 3, 0, WH, tc);
  for (const v of [mid, WH - 3]) { quadX(wx, z0, z1, v, v + 2, tc); quadZ(z0, hx0, wx, v, v + 2, shade(tc, 0.9)); }
  for (let u = hx0; u < wx - 2; u += 14) {
    quadZ(z0, u, u + 3, 0, WH, shade(tc, 0.9));
    if (u + 14 < wx) { l3([u + 3, z0, mid + 2], [u + 14, z0, WH - 3], tc); l3([u + 3, z0, WH - 3], [u + 14, z0, mid + 2], tc); }
  }
}

function stucco(g) {
  const { h, z0, WH } = g;
  for (let i = 0; i < 14; i++) {
    const [x, y] = proj(g.X(lerp(L.houseX0 + 2, L.wallX - 2, hash(h.seed, i))), z0, lerp(2, WH - 2, hash(h.seed, i + 30)));
    rectL(x, y, CONFIG.pixelSize, CONFIG.pixelSize, shade(h.wall, 0.88));
  }
}

// Windows on the street wall match the hit zones in applyPaperHit.
function houseOpenings(g) {
  const { h, st, q, l3, quadX, quadZ, z0, WH, cz } = g;
  const wx = L.wallX, hx0 = L.houseX0;
  const shop = st.porch === 'stoop';
  const frame = st.finish === 'tudor' || st.finish === 'stucco' ? h.trim : COLORS.trim;
  const zones = hitZones(h).windows;
  const wh0 = shop ? 5 : 12, wh1 = shop ? Math.min(WH - 12, 22) : Math.min(WH - 8, 30);
  const pane = shop ? 24 : st.roof === 'flat' ? 10 : 14;
  zones.forEach(([lo, hi], wi) => {
    quadX(wx, lo, hi, wh0 - 2, wh1 + 2, frame);
    if (h.windows[wi] && !g.baking) {
      quadX(wx, lo + 2, hi - 2, wh0, wh1, COLORS.windowBroken);
      l3([wx, lo + 4, wh1 - 2], [wx, (lo + hi) / 2, wh0 + 4], COLORS.crack);
      l3([wx, hi - 4, wh0 + 2], [wx, (lo + hi) / 2 + 4, wh1 - 3], COLORS.crack);
    } else {
      quadX(wx, lo + 2, hi - 2, wh0, wh1, COLORS.window);
      quadX(wx, lo + 2, hi - 2, wh1 - 4, wh1, COLORS.windowShine);

      for (let m = lo + pane; m < hi - 8; m += pane) quadX(wx, m, m + 2, wh0, wh1, frame);
      if (st.arches) {   // arched top on each pane (Moorish arcade look)
        for (let m = lo + 2; m < hi - 6; m += pane) {
          const m1 = Math.min(hi - 2, m + pane - 2), mc = (m + m1) / 2, r = (m1 - m) / 2;
          const arc = (rr) => { const pts = []; for (let i = 0; i <= 6; i++) { const a = (i / 6) * Math.PI; pts.push([wx, mc + Math.cos(a) * rr, wh1 + Math.sin(a) * rr * 0.8]); } return pts; };
          q(arc(r + 1.5), frame);
          q(arc(r), COLORS.window);
        }
      }
    }
    // Upper floor (decoration only; papers fly at ground-floor height)
    if (WH >= 44 && !shop) {
      const u0 = wh1 + 8, u1 = Math.min(WH - 6, wh1 + 22);
      for (let m = lo + 2; m + 10 < hi; m += 16) {
        quadX(wx, m, m + 10, u0 - 1, u1 + 1, frame);
        quadX(wx, m + 1, m + 9, u0, u1, shade(COLORS.window, 0.85));
        if (st.balconies) {   // wrought-iron balcony
          g.box(wx, wx + 4, m - 1, m + 11, u0 - 3, u0 - 1, shade(h.wall, 0.88));
          l3([wx + 4, m - 1, u0 + 3], [wx + 4, m + 11, u0 + 3], '#2b2b35');
        }
      }
    }
  });

  // Door
  const doorCol = h.sub ? COLORS.doorSub : st.door === 'glass' ? COLORS.window : COLORS.doorPlain;
  if (st.door === 'arch') {
    const arch = (r, hh) => {
      const pts = [[wx, cz - r, 0], [wx, cz + r, 0]];
      for (let i = 0; i <= 6; i++) { const a = (i / 6) * Math.PI; pts.push([wx, cz + Math.cos(a) * r, hh + Math.sin(a) * r]); }
      return pts;
    };
    q(arch(9, 18), frame);
    q(arch(7, 18), doorCol);
  } else {
    quadX(wx, cz - 9, cz + 9, 0, 26, frame);
    quadX(wx, cz - 7, cz + 7, 0, 24, doorCol);
    if (st.door === 'glass') quadX(wx, cz - 1, cz + 1, 0, 24, frame);
  }
  q([[wx, cz + 3, 11], [wx, cz + 5, 11], [wx, cz + 5, 13], [wx, cz + 3, 13]], COLORS.perfect);

  // Camera-facing wall: mural, window grid, or a window or two
  if (h.mural) drawMural(g);
  else if (theme().shopSigns && st.porch === 'stoop') { quadZ(z0, 22, 42, 6, Math.min(16, WH - 26), frame); quadZ(z0, 24, 40, 8, Math.min(14, WH - 28), shade(COLORS.window, 0.8)); }   // small window under the sign
  else if (WH >= 50) {
    for (let v = 8; v + 10 < WH - 4; v += 15) {
      for (let u = hx0 + 5; u + 9 < wx - 3; u += 14) { quadZ(z0, u, u + 9, v, v + 10, frame); quadZ(z0, u + 1, u + 8, v + 1, v + 9, shade(COLORS.window, 0.75)); }
    }
  } else {
    quadZ(z0, 30, 52, 12, 28, frame);
    quadZ(z0, 32, 50, 14, 26, shade(COLORS.window, 0.8));
    if (WH >= 44) { quadZ(z0, 32, 50, 34, Math.min(WH - 4, 46), frame); quadZ(z0, 34, 48, 36, Math.min(WH - 6, 44), shade(COLORS.window, 0.8)); }
  }
}

// Jazz mural: color bands, a big disc and some music notes (no text, no logos).
function drawMural(g) {
  const { h, q, l3, quadZ, z0, WH } = g;
  const pal = h.mural, r = mulberry32(h.seed);
  const xa = L.houseX0 + 4, xb = L.wallX - 4, va = 4, vb = WH - 6;
  quadZ(z0, xa, xb, va, vb, pal[0]);
  for (let i = 0; i < 3; i++) {
    const u = lerp(xa, xb - 12, r()), w = 5 + r() * 7;
    q([[u, z0, va], [Math.min(xb, u + w), z0, va], [Math.min(xb, u + w + 10), z0, vb], [Math.min(xb, u + 10), z0, vb]], pal[1 + (i % 3)]);
  }
  const cu = lerp(xa + 10, xb - 10, r()), cv = lerp(va + 10, vb - 10, r()), rad = Math.min(9, (vb - va) / 3);
  const disc = [];
  for (let i = 0; i < 12; i++) { const a = (i / 12) * Math.PI * 2; disc.push([cu + Math.cos(a) * rad, z0, cv + Math.sin(a) * rad]); }
  q(disc, pal[1]);
  q(disc.map(([x, z, v]) => [lerp(cu, x, 0.3), z, lerp(cv, v, 0.3)]), pal[0]);
  for (let i = 0; i < 3; i++) {
    const nu = lerp(xa + 3, xb - 8, r()), nv = lerp(va + 2, vb - 12, r());
    q([[nu, z0, nv], [nu + 4, z0, nv], [nu + 4, z0, nv + 3], [nu, z0, nv + 3]], '#ffffff');
    l3([nu + 4, z0, nv + 1], [nu + 4, z0, nv + 10], '#ffffff');
    l3([nu + 4, z0, nv + 10], [nu + 7, z0, nv + 7], '#ffffff');
  }
}

// Broken windows, drawn live over the cached house (no re-bake when one breaks).
function houseBrokenWindows(g) {
  const { h, st, l3, quadX, WH } = g, wx = L.wallX, shop = st.porch === 'stoop';
  const frame = st.finish === 'tudor' || st.finish === 'stucco' ? h.trim : COLORS.trim;
  const wh0 = shop ? 5 : 12, wh1 = shop ? Math.min(WH - 12, 22) : Math.min(WH - 8, 30);
  hitZones(h).windows.forEach(([lo, hi], wi) => {
    if (!h.windows[wi]) return;
    quadX(wx, lo, hi, wh0 - 2, wh1 + 2, frame);
    quadX(wx, lo + 2, hi - 2, wh0, wh1, COLORS.windowBroken);
    l3([wx, lo + 4, wh1 - 2], [wx, (lo + hi) / 2, wh0 + 4], COLORS.crack);
    l3([wx, hi - 4, wh0 + 2], [wx, (lo + hi) / 2 + 4, wh1 - 3], COLORS.crack);
  });
}

// Glint sweeping across non-subscriber windows ("this one's breakable"), drawn live.
function houseGlints(g) {
  const { h, st, l3, WH } = g, wx = L.wallX, shop = st.porch === 'stoop';
  const wh0 = shop ? 5 : 12, wh1 = shop ? Math.min(WH - 12, 22) : Math.min(WH - 8, 30);
  hitZones(h).windows.forEach(([lo, hi], wi) => {
    if (h.windows[wi]) return;
    const ph = (g.t * 0.9 + hash(h.seed, wi) * 3) % 1.6;
    if (ph >= 0.45) return;
    const zg = lerp(lo + 3, hi - 6, ph / 0.45);
    l3([wx, zg, wh0 + 1], [wx, zg + 4, wh1 - 1], '#ffffff');
    l3([wx, zg + 2, wh0 + 1], [wx, zg + 6, wh1 - 1], COLORS.windowShine);
    if (ph < 0.18) { const [sx, sy0] = proj(g.X(wx), hi - 3, wh1 + 2), ps = CONFIG.pixelSize; rectL(sx - ps, sy0, ps * 3, ps, '#ffffff'); rectL(sx, sy0 - ps, ps, ps * 3, '#ffffff'); }
  });
}

function gableRoof(g) {
  const { h, st, q, l3, box, z0, z1, WH, rh } = g;
  const hx0 = L.houseX0, wx = L.wallX, eh = WH - 2;
  const e0 = L.eaveX0, e1 = L.eaveX1, rx = L.ridgeX, ez0 = z0 - 4, ez1 = z1 + 4;
  q([[hx0, z0, WH], [wx, z0, WH], [rx, z0, rh]], shade(h.wall, 0.72));
  if (st.finish === 'tudor') {   // half-timbering in the gable
    for (const f of [0.3, 0.5, 0.7]) {
      const u = lerp(hx0, wx, f), top = WH + (1 - Math.abs(u - rx) / (rx - hx0)) * (rh - WH);
      l3([u, z0, WH], [u, z0, top - 1], h.trim);
    }
  }
  q([[e0, ez0, eh], [e0, ez1, eh], [rx, ez1, rh], [rx, ez0, rh]], shade(h.roof, 0.7));
  if (h.chimney) {
    const cz0 = z0 + h.len * 0.62;
    box(24, 32, cz0, cz0 + 10, WH + 6, rh + 6, st.finish === 'tudor' ? COLORS.stone : COLORS.brick);
  }
  q([[e1, ez0, eh], [e1, ez1, eh], [rx, ez1, rh], [rx, ez0, rh]], h.roof);
  if (st.roof === 'tile') clayTiles(g, e0, e1, rx, eh, rh, ez0, ez1);
  else for (const f of [0.33, 0.66]) {
    const x = lerp(e1, rx, f), hh = lerp(eh, rh, f);
    l3([x, ez0, hh], [x, ez1, hh], shade(h.roof, 0.82));
  }
  l3([rx, ez0, rh], [rx, ez1, rh], shade(h.roof, 1.35));
  l3([e1, ez0, eh], [e1, ez1, eh], COLORS.outline);
  l3([e0, ez0, eh], [rx, ez0, rh], COLORS.outline);
  l3([rx, ez0, rh], [e1, ez0, eh], COLORS.outline);
}

// Spanish clay tiles from above: each slope is filled once with a small
// repeating tile pattern (crown / base / trough rows with scallops), shifted
// every frame so it scrolls with the street. Cheap: two fills per roof.
const tileCache = new Map();
function tilePattern(color) {
  let pat = tileCache.get(color);
  if (!pat) {
    const crown = shade(color, 1.25), trough = shade(color, 0.72);
    const c = spriteFromFn(4, 3, (px) => {
      for (let x = 0; x < 4; x++) { px(x, 0, x === 3 ? color : crown); px(x, 1, color); px(x, 2, trough); }
    });
    pat = pix.createPattern(c, 'repeat');
    tileCache.set(color, pat);
  }
  const off = ((view.bikeY + view.camZ) / CONFIG.pixelSize + PAD) % 3;   // keep the rows glued to the world
  if (pat.setTransform) pat.setTransform(new DOMMatrix([1, 0, 0, 1, 0, off]));
  return pat;
}
function clayTiles(g, e0, e1, rx, eh, rh, ez0, ez1) {
  const { h, q, l3 } = g;
  q([[e0, ez0, eh], [e0, ez1, eh], [rx, ez1, rh], [rx, ez0, rh]], tilePattern(shade(h.roof, 0.78)));
  q([[e1, ez0, eh], [e1, ez1, eh], [rx, ez1, rh], [rx, ez0, rh]], tilePattern(h.roof));
  q([[rx - 1.5, ez0, rh], [rx + 1.5, ez0, rh], [rx + 1.5, ez1, rh], [rx - 1.5, ez1, rh]], shade(h.roof, 0.7));   // ridge cap
}

// Rooftop terrace (Plaza): tiled deck, parapet with tile coping, umbrella, pots, stair hut.
function terraceRoof(g) {
  const { h, q, l3, box, z0, z1, WH } = g;
  const hx0 = L.houseX0, wx = L.wallX;
  q([[hx0, z0, WH], [wx, z0, WH], [wx, z1, WH], [hx0, z1, WH]], h.roof);
  for (let zz = z0 + 12; zz < z1; zz += 12) l3([hx0, zz, WH], [wx, zz, WH], shade(h.roof, 0.85));
  for (let xx = hx0 + 12; xx < wx; xx += 12) l3([xx, z0, WH], [xx, z1, WH], shade(h.roof, 0.85));
  const wall = shade(h.wall, 1.05), cap = '#b8502f';
  box(hx0, wx + 1, z0 - 1, z0 + 2, WH, WH + 5, wall, cap);
  box(hx0, wx + 1, z1 - 2, z1 + 1, WH, WH + 5, wall, cap);
  box(hx0 - 1, hx0 + 2, z0, z1, WH, WH + 5, wall, cap);
  box(wx - 2, wx + 1, z0, z1, WH, WH + 5, wall, cap);
  box(hx0 + 4, hx0 + 18, z1 - 20, z1 - 6, WH, WH + 12, shade(h.wall, 0.92), '#b8502f');   // stair hut
  const uz = z0 + h.len * 0.45, ux = (hx0 + wx) / 2 + 6, col = h.accent || '#2f5d4a';
  box(ux - 1, ux + 1, uz - 1, uz + 1, WH, WH + 13, '#4a4d55');   // umbrella + table
  fillPoly(ell3(ux, uz, 11, 8, WH + 15, 8), col);
  fillPoly(ell3(ux, uz, 5, 4, WH + 16, 8), shade(col, 1.25));
  for (const [px, pz] of [[hx0 + 8, z0 + 8], [wx - 8, z0 + 8], [wx - 8, uz + 16]]) {   // potted plants
    box(px - 3, px + 3, pz - 3, pz + 3, WH, WH + 5, '#b8613f');
    fillPoly(ell3(px, pz, 4, 3, WH + 7, 8), '#3f8a3a');
    pixelAt(px, pz, WH + 8, '#ff5a5f');
  }
}

// Generic shop sign on the camera-facing front of a Plaza shop (no real names).
const SIGN_FONT = {
  A: ['.#.', '#.#', '###', '#.#', '#.#'], B: ['##.', '#.#', '##.', '#.#', '##.'], C: ['.##', '#..', '#..', '#..', '.##'],
  E: ['###', '#..', '##.', '#..', '###'], É: ['###', '#..', '##.', '#..', '###'], F: ['###', '#..', '##.', '#..', '#..'], G: ['.##', '#..', '#.#', '#.#', '.##'],
  H: ['#.#', '#.#', '###', '#.#', '#.#'], I: ['###', '.#.', '.#.', '.#.', '###'], K: ['#.#', '#.#', '##.', '#.#', '#.#'],
  O: ['.#.', '#.#', '#.#', '#.#', '.#.'], P: ['##.', '#.#', '##.', '#..', '#..'], R: ['##.', '#.#', '##.', '#.#', '#.#'],
  S: ['.##', '#..', '.#.', '..#', '##.'], T: ['###', '.#.', '.#.', '.#.', '.#.'], Y: ['#.#', '#.#', '.#.', '.#.', '.#.'],
};
function shopSign(g) {
  const { h, z0, WH, X } = g, ps = CONFIG.pixelSize, words = theme().shopSigns;
  if (!words) return;
  const word = words[h.seed % words.length];
  const a = proj(X(L.houseX0 + 3), z0, WH - 3), b = proj(X(L.wallX - 3), z0, WH - 23);
  const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
  rectL(x0, y0, x1 - x0, y1 - y0, PAL.k);
  rectL(x0 + ps, y0 + ps, x1 - x0 - ps * 2, y1 - y0 - ps * 2, h.accent || '#8c2f2f');
  const tw = (word.length * 4 - 1) * ps, tx = Math.round(((x0 + x1) / 2 - tw / 2) / ps) * ps, ty = Math.round(((y0 + y1) / 2 - 2.5 * ps) / ps) * ps + ps;
  [...word].forEach((ch, i) => {
    const glyph = SIGN_FONT[ch];
    if (!glyph) return;
    glyph.forEach((row, ry) => { for (let rx = 0; rx < 3; rx++) if (row[rx] === '#') rectL(tx + (i * 4 + rx) * ps, ty + ry * ps, ps, ps, '#f7f4ea'); });
    if (ch === 'É') rectL(tx + (i * 4 + 1) * ps, ty - 2 * ps, ps, ps, '#f7f4ea');   // the accent
  });
}

function flatRoof(g) {
  const { h, st, q, quadX, box, z0, z1, WH } = g;
  const hx0 = L.houseX0, wx = L.wallX, cap = shade(h.wall, 1.12);
  q([[hx0, z0, WH], [wx, z0, WH], [wx, z1, WH], [hx0, z1, WH]], h.roof);
  if (h.tower) {   // rooftop water tank
    const tz = z0 + h.len * 0.55;
    for (const [a, b] of [[24, 26], [36, 38]]) box(a, b, tz, tz + 2, WH, WH + 12, PAL.k);
    box(22, 40, tz - 6, tz + 8, WH + 12, WH + 26, '#7a5a43');
    box(25, 37, tz - 3, tz + 5, WH + 26, WH + 30, '#5a4130');
  } else {
    box(26, 38, z0 + h.len * 0.6, z0 + h.len * 0.6 + 10, WH, WH + 6, '#9aa0a8');
  }
  box(wx - 2, wx + 1, z0, z1, WH, WH + 4, cap);
  box(hx0, wx + 1, z0 - 1, z0 + 2, WH, WH + 4, cap);
  if (st.porch === 'stoop') {   // sign band with pixel "lettering"
    quadX(wx, z0 + 8, z1 - 8, WH - 9, WH - 3, h.accent);
    for (let zz = z0 + 14, i = 0; zz < z1 - 14; zz += 5, i++) {
      if (hash(h.seed, i) < 0.7) quadX(wx, zz, zz + 3, WH - 7, WH - 5, '#ffffff');
    }
  }
}

function housePorch(g) {
  const { h, st, q, l3, box, z0, z1, cz } = g;
  const wx = L.wallX, ph = L.porchHalf, px1 = L.porchX1;
  switch (st.porch) {
    case 'deep': {   // bungalow: wide porch, tapered columns on stone piers
      box(wx, px1, cz - ph - 2, cz + ph + 2, 0, 5, COLORS.stone);
      box(px1, L.stepsX, cz - 9, cz + 9, 0, 2, shade(COLORS.stone, 0.9));   // front steps
      for (const s of [1, -1]) {
        const pz = cz + s * (ph - 2);
        box(px1 - 8, px1 - 1, pz - 3.5, pz + 3.5, 5, 15, COLORS.stone);
        box(px1 - 7, px1 - 2, pz - 2.5, pz + 2.5, 15, 29, h.trim);
      }
      const pr = ph + 5;
      q([[wx, cz - pr, 33], [wx, cz + pr, 33], [px1 + 2, cz + pr, 28], [px1 + 2, cz - pr, 28]], shade(h.roof, 1.1));
      l3([px1 + 2, cz - pr, 28], [px1 + 2, cz + pr, 28], COLORS.outline);
      break;
    }
    case 'stoop': {   // shop step + striped awning over the display windows
      box(wx, wx + 5, cz - 10, cz + 10, 0, 3, COLORS.stone);
      const za = z0 + 6, zb = z1 - 6;
      for (let zz = za, i = 0; zz < zb; zz += 10, i++) {
        const ze = Math.min(zb, zz + 10);
        q([[wx, zz, 26], [wx, ze, 26], [wx + 14, ze, 21], [wx + 14, zz, 21]], i % 2 ? '#f6f3ea' : h.accent);
      }
      l3([wx + 14, za, 21], [wx + 14, zb, 21], COLORS.outline);
      break;
    }
    case 'canopy':
      box(wx, wx + 5, cz - 12, cz + 12, 0, 3, COLORS.stone);
      box(wx, wx + 12, cz - 14, cz + 14, 26, 28, '#2b2b35');
      break;
    default: {
      box(wx, px1, cz - ph, cz + ph, 0, 4, COLORS.porch);
      box(px1, L.stepsX, cz - 8, cz + 8, 0, 2, shade(COLORS.porch, 0.85));   // front steps
      for (const s of [1, -1]) {
        const pz = cz + s * (ph - 3);
        box(px1 - 4, px1 - 1, pz - 1.5, pz + 1.5, 4, 22, st.finish === 'tudor' || st.finish === 'stucco' ? h.trim : COLORS.trim);
      }
      const pr = ph + 2;
      q([[wx, cz - pr, 26], [wx, cz + pr, 26], [px1 + 1, cz + pr, 21], [px1 + 1, cz - pr, 21]], shade(h.roof, 1.15));
      l3([px1 + 1, cz - pr, 21], [px1 + 1, cz + pr, 21], COLORS.outline);
    }
  }
}

// Game Day: pennants under the eaves and a waving flag by the porch.
function houseFlags(g) {
  const { q, box, z0, z1, WH, cz, t } = g;
  const wx = L.wallX;
  for (let zz = z0 + 6, i = 0; zz + 10 < z1 - 4; zz += 12, i++) {
    q([[wx, zz, WH - 3], [wx, zz + 10, WH - 3], [wx, zz + 5, WH - 11]], i % 2 ? COLORS.flagGold : COLORS.flagRed);
  }
  const pz = cz + L.porchHalf + 10;
  box(97, 99, pz - 1, pz + 1, 0, 46, '#c9ccd2');
}
function houseFlagWave(g) {
  const { q, cz, t } = g, pz = cz + L.porchHalf + 10;
  const wave = (i) => Math.sin(t * 6 + i) * 1.5;
  for (let i = 0; i < 4; i++) {
    const xa = 99 + i * 4, xb = xa + 4;
    q([[xa, pz, 34 + wave(i)], [xb, pz, 34 + wave(i + 1)], [xb, pz, 44 + wave(i + 1)], [xa, pz, 44 + wave(i)]],
      i % 2 ? COLORS.flagGold : COLORS.flagRed);
  }
}

// Trash cans, fences and lawn ornaments; knocked ones lie on the ground.
function drawProp(h, p) {
  const x = sideX(h.side, p.lx), y = sy(p.z), z = p.z;
  if (y < -40 || y > view.H + 40) return;
  switch (p.type) {
    case 'trash':
      if (!p.knocked) {
        drawSpriteC(SPR.shadowS, x + 2, y + 3);
        box3(x - 4, x + 4, z - 4, z + 4, 0, 13, COLORS.trash);
        box3(x - 5, x + 5, z - 5, z + 5, 13, 15, shade(COLORS.trash, 0.75));
      } else {
        for (let i = 0; i < 5; i++) rectL(x + (i - 2) * 5, y + ((i * 7) % 5) - 6, 2, 2, COLORS.garbage[i % 3]);
        box3(x - 7, x + 7, z - 4, z + 4, 0, 7, COLORS.trash);
        box3(x + 9, x + 15, z + 2, z + 8, 0, 2, shade(COLORS.trash, 0.75));
      }
      break;
    case 'fence': {
      const z0 = z - p.hz, z1 = z + p.hz;
      const fc = theme().paved ? '#2b2b35' : COLORS.fence;   // Plaza: wrought-iron railing
      if (!p.knocked) {
        for (let zz = z0; zz <= z1; zz += 7) box3(x - 1, x + 1, zz - 1, zz + 1, 0, 13, fc);
        for (const hh of [4, 9]) poly3([[x, z0, hh], [x, z1, hh], [x, z1, hh + 2], [x, z0, hh + 2]], shade(fc, 0.85));
      } else {
        const out = sideX(h.side, p.lx - 14);
        poly3([[x, z0, 0], [x, z1, 0], [out, z1, 0], [out, z0, 0]], shade(COLORS.fence, 0.9));
        for (let zz = z0 + 3; zz < z1; zz += 7) poly3([[x, zz, 0], [x, zz + 1, 0], [out, zz + 1, 0], [out, zz, 0]], shade(COLORS.fence, 0.7));
      }
      break;
    }
    default: {   // flamingo / gnome (Plaza: terracotta urns with flowers)
      if (theme().paved) {
        if (!p.knocked) {
          drawSpriteC(SPR.shadowS, x + 1, y + 2);
          box3(x - 4, x + 4, z - 4, z + 4, 0, 8, '#b8613f', '#8a4a30');
          box3(x - 5, x + 5, z - 5, z + 5, 8, 10, '#c97a52');
          fillPoly(ell3(x, z, 5, 4, 12, 8), '#3f8a3a');
          for (let i = 0; i < 4; i++) pixelAt(x - 3 + i * 2, z - 1 + (i % 2) * 2, 13, ['#ff5a5f', '#ffd23f', '#f15bb5', '#ffffff'][(i + (p.type === 'gnome' ? 2 : 0)) % 4]);
        } else {
          box3(x - 6, x + 6, z - 3, z + 3, 0, 6, '#b8613f');
          for (let i = 0; i < 4; i++) rectL(x + (i - 2) * 4, y - 2 + (i % 2) * 3, 2, 2, '#3f8a3a');
        }
        break;
      }
      const spr = SPR[p.type];
      drawSpriteC(SPR.shadowS, x, y + 1);
      if (!p.knocked) drawSprite(spr, x, y);
      else drawSprite(spr, x, y, h.side * Math.PI / 2);
    }
  }
}

function drawMailbox(h, t) {
  const mx = sideX(h.side, L.mailboxX), mz = h.mailZ;
  if (canDeliver(h)) {
    const ph = Math.round((0.5 + 0.5 * Math.sin(t * 6)) * 4);
    cachedAt(`halo|${mx}|${ph}`, -20, 20, 2, mz, () => mailboxHalo(mx, 0, ph / 4), mx - 28, mx + 28);
  }
  cachedAt(`mb|${mx}|${h.side}|${h.sub ? 1 : 0}|${h.delivered ? 1 : 0}|${theme().paved ? 1 : 0}`, -10, 10, 30, mz, () => mailboxBody(h, mx, 0), mx - 14, mx + 14);
}
function mailboxHalo(mx, mz, pulse) {
  {
    pix.globalAlpha = 0.25 + pulse * 0.15;
    fillPoly(ellipsePts(mx, mz, 16, 11, 16), COLORS.perfect);
    pix.globalAlpha = 0.55;
    pix.fillStyle = PAL.k;
    ringPixels(mx, mz, 20 + pulse * 4, 15 + pulse * 3);
    pix.globalAlpha = 0.9;
    pix.fillStyle = COLORS.perfect;
    ringPixels(mx, mz, 18 + pulse * 4, 13 + pulse * 3);
    pix.globalAlpha = 1;
  }
}
function mailboxBody(h, mx, mz) {
  if (theme().paved) {   // Plaza: a newspaper box on a short pedestal (same hit zone as a mailbox)
    const col = h.sub ? COLORS.mailboxSub : '#2f5d4a';
    box3(mx - 2, mx + 2, mz - 2, mz + 2, 0, 5, '#2b2b35');
    box3(sideX(h.side, L.mailboxX - 4), sideX(h.side, L.mailboxX + 4), mz - 6, mz + 6, 5, 17, col, shade(col, 1.2));
    poly3([[sideX(h.side, L.mailboxX + 4), mz - 4, 9], [sideX(h.side, L.mailboxX + 4), mz + 4, 9], [sideX(h.side, L.mailboxX + 4), mz + 4, 15], [sideX(h.side, L.mailboxX + 4), mz - 4, 15]], '#e8e2d0');   // window with papers
    if (h.delivered) box3(sideX(h.side, L.mailboxX + 4), sideX(h.side, L.mailboxX + 6), mz - 2, mz + 3, 14, 25, COLORS.flag);
    return;
  }
  box3(mx - 1, mx + 1, mz - 1, mz + 1, 0, 11, COLORS.post);
  box3(sideX(h.side, L.mailboxX - 4), sideX(h.side, L.mailboxX + 4), mz - 6, mz + 6, 11, 18,
    h.sub ? COLORS.mailboxSub : COLORS.mailbox);
  if (h.delivered) box3(sideX(h.side, L.mailboxX + 4), sideX(h.side, L.mailboxX + 6), mz - 2, mz + 3, 14, 25, COLORS.flag);
}

// --- Plaza (Wednesday): corner towers, grand fountains, lamp posts, planters ---
// A Plaza building can have a corner tower: a brick bell tower with a clay
// tile pyramid cap, or a stucco tower with a small glazed-tile dome. Drawn
// from above so the tops show; the shadow is drawn with the ground.
const SPIRE = { x0: 50, x1: 70, off: 8, len: 20, bell: 58, dome: 34, point: 46 };   // near the street front so the top stays on screen
function spireBox(g) {
  const za = g.z0 + SPIRE.off;
  return { x0: SPIRE.x0, x1: SPIRE.x1, za, zb: za + SPIRE.len, top: g.WH + SPIRE[g.h.spire] };
}
function drawSpireShadow(g) {
  const s = spireBox(g), len = s.top * (theme().paved ? 0.7 : 0.3);   // late-day sun in the Plaza: long shadows
  g.q([[s.x0, s.za - len, 0], [s.x1, s.za - len, 0], [s.x1, s.zb, 0], [s.x0, s.zb, 0]], COLORS.shadow);
}
function drawSpire(g) {
  const { h, q, l3, box, quadZ } = g, s = spireBox(g), cx = (s.x0 + s.x1) / 2, cz = (s.za + s.zb) / 2;
  const dark = '#2a1d18';
  if (h.spire === 'point') {   // stucco tower with a tall pointed tile roof
    box(s.x0, s.x1, s.za, s.zb, 0, s.top, h.wall);
    for (const v of [s.top - 16, s.top - 30]) {   // arched windows up the tower
      quadZ(s.za, cx - 3, cx + 3, v, v + 9, dark);
      q([[cx - 3, s.za, v + 9], [cx + 3, s.za, v + 9], [cx, s.za, v + 12]], dark);
    }
    box(s.x0 - 1, s.x1 + 1, s.za - 1, s.zb + 1, s.top, s.top + 2, shade(h.wall, 1.1));
    const apex = s.top + 28, r0 = shade(h.roof, 0.8), r1 = h.roof, r2 = shade(h.roof, 1.18);
    q([[s.x0 - 1, s.za - 1, s.top + 2], [s.x1 + 1, s.za - 1, s.top + 2], [cx, cz, apex]], r0);
    q([[s.x1 + 1, s.za - 1, s.top + 2], [s.x1 + 1, s.zb + 1, s.top + 2], [cx, cz, apex]], r1);
    q([[s.x0 - 1, s.zb + 1, s.top + 2], [s.x0 - 1, s.za - 1, s.top + 2], [cx, cz, apex]], r2);
    for (let k = 1; k < 4; k++) l3([lerp(s.x0, cx, k / 4), lerp(s.za, cz, k / 4), lerp(s.top + 2, apex, k / 4)], [lerp(s.x1, cx, k / 4), lerp(s.za, cz, k / 4), lerp(s.top + 2, apex, k / 4)], shade(h.roof, 1.3));
    l3([cx, cz, apex], [cx, cz, apex + 5], COLORS.perfect);
    return;
  }
  if (h.spire === 'bell') {
    box(s.x0, s.x1, s.za, s.zb, 0, s.top, COLORS.brick);
    for (let v = 8; v < s.top - 18; v += 7) l3([s.x0, s.za, v], [s.x1, s.za, v], shade(COLORS.brick, 0.78));
    for (const [a, b] of [[s.x0 + 3, cx - 1], [cx + 1, s.x1 - 3]]) {   // arched belfry openings
      quadZ(s.za, a, b, s.top - 16, s.top - 6, dark);
      q([[a, s.za, s.top - 6], [b, s.za, s.top - 6], [(a + b) / 2, s.za, s.top - 3]], dark);
    }
    box(s.x0 - 1, s.x1 + 1, s.za - 1, s.zb + 1, s.top, s.top + 2, COLORS.limestone);   // cornice
    const apex = s.top + 18;
    q([[s.x0 - 1, s.za - 1, s.top + 2], [s.x1 + 1, s.za - 1, s.top + 2], [cx, cz, apex]], shade(h.roof, 0.85));
    q([[s.x1 + 1, s.za - 1, s.top + 2], [s.x1 + 1, s.zb + 1, s.top + 2], [cx, cz, apex]], h.roof);
    l3([cx, cz, apex], [cx, cz, apex + 5], COLORS.perfect);   // finial
  } else {
    box(s.x0, s.x1, s.za, s.zb, 0, s.top, h.wall);
    quadZ(s.za, cx - 3, cx + 3, s.top - 14, s.top - 4, dark);
    box(s.x0 + 2, s.x1 - 2, s.za + 2, s.zb - 2, s.top, s.top + 5, shade(h.wall, 1.1));   // drum
    const r = (s.x1 - s.x0) / 2 - 2, tiles = ['#1f6f73', '#2a8a8a', '#3fa3a0', '#7fd0c4'];
    for (let k = 0; k < 6; k++) {   // stacked rings, lighter toward the top = a dome
      const f = k / 6, rr = r * Math.sqrt(1 - f * f);
      fillPoly(ell3(sideX(h.side, cx), cz, rr, rr * 0.9, s.top + 5 + f * r * 1.1, 14), tiles[Math.min(3, k)]);
    }
    l3([cx, cz, s.top + 5 + r * 1.1], [cx, cz, s.top + 11 + r * 1.1], COLORS.perfect);
  }
}

// Multi-tier ornate fountain: wide basin, two raised bowls, a bronze figure
// on top, water spilling over each rim. s scales the whole thing.
// Grand fountain in layers: the stone and still water are cached, the moving
// water is drawn live between them (same order as before), and skipped in
// low quality.
function grandFountainPart(x, z, t, s, part) {
  const stone = COLORS.limestone, H1 = 16 * s, H2 = 26 * s, H3 = 34 * s;
  if (part === 'lower') {
    fillPoly(ell3(x, z - 4, 26 * s, 17 * s, 0, 18), COLORS.shadow);
    fillPoly(ell3(x, z, 24 * s, 16 * s, 0, 18), shade(stone, 0.68));
    fillPoly(ell3(x, z, 24 * s, 16 * s, 6, 18), stone);
    fillPoly(ell3(x, z, 21 * s, 14 * s, 6, 18), COLORS.water);
  } else if (part === 'ripples') {
    for (let i = 0; i < 8; i++) {
      const r = ((t * 9 + i * 4) % 20) * s, a = i * 0.8;
      pixelAt(x + Math.cos(a) * r, z + Math.sin(a) * r * 0.65, 6, COLORS.waterLight);
    }
  } else if (part === 'upper') {
    box3(x - 3 * s, x + 3 * s, z - 3 * s, z + 3 * s, 6, H1, stone);
    fillPoly(ell3(x, z, 12 * s, 8 * s, H1, 14), shade(stone, 0.85));
    fillPoly(ell3(x, z, 10 * s, 6.5 * s, H1 + 1, 14), COLORS.water);
    box3(x - 2 * s, x + 2 * s, z - 2 * s, z + 2 * s, H1, H2, stone);
    fillPoly(ell3(x, z, 6 * s, 4 * s, H2, 12), shade(stone, 0.85));
    fillPoly(ell3(x, z, 4.5 * s, 3 * s, H2 + 1, 12), COLORS.water);
  } else if (part === 'spill') {
    for (const [r, top, bottom] of [[11 * s, H1, 6], [6 * s, H2, H1]]) {   // water spilling over the rims
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2, ph = (t * 1.6 + i * 0.37) % 1;
        pixelAt(x + Math.cos(a) * r, z + Math.sin(a) * r * 0.66, lerp(top, bottom, ph), COLORS.waterLight);
      }
    }
  } else if (part === 'top') {
    box3(x - 1.5 * s, x + 1.5 * s, z - s, z + s, H2, H3, COLORS.bronze);   // sculpture
    pixelAt(x, z, H3 + 2 * s, shade(COLORS.bronze, 1.25));
  } else if (part === 'spray') {
    for (let k = 0; k < 4; k++) pixelAt(x + (k - 1.5) * 2, z, H3 + 4 * s + ((t * 18 + k * 5) % 6), '#ffffff');
  }
}
function drawGrandFountain(x, z, t, s) {
  const key = `${x}|${s.toFixed(3)}`, anim = gfxHigh();
  cachedAt('gfL|' + key, -6 - 17 * s - 2, 17 * s + 2, 10, z, () => grandFountainPart(x, 0, 0, s, 'lower'), x - 30 * s - 6, x + 30 * s + 6);
  if (anim) grandFountainPart(x, z, t, s, 'ripples');
  cachedAt('gfU|' + key, -8 * s - 3, 8 * s + 3, 28 * s + 4, z, () => grandFountainPart(x, 0, 0, s, 'upper'), x - 16 * s - 6, x + 16 * s + 6);
  if (anim) grandFountainPart(x, z, t, s, 'spill');
  grandFountainPart(x, z, t, s, 'top');
  if (anim) grandFountainPart(x, z, t, s, 'spray');
}

// Ornate iron lamp post with three globe lights.
// Lamp head: five white globes on curled iron arms, with a soft glow (drawn once).
SPR.lampHead = (() => {
  const W = 17, H = 15, c = makeCanvas(W, H), g = c.getContext('2d');
  const globes = [[3, 8], [13, 8], [8, 10], [5, 5], [11, 5], [8, 2]].slice(0, 5).concat([[8, 3]]).filter((v, i, a) => a.findIndex((o) => o[0] === v[0] && o[1] === v[1]) === i).slice(0, 5);
  const px = (x, y, col, a = 1) => { g.globalAlpha = a; g.fillStyle = col; g.fillRect(x, y, 1, 1); };
  for (const [gx, gy] of globes) for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) if (x * x + y * y <= 10) px(gx + x, gy + y, '#fff3b0', 0.3);   // glow
  for (const [gx, gy] of globes) {   // arms from the capital (8, 13)
    const n = 8; for (let i = 0; i <= n; i++) px(Math.round(lerp(8, gx, i / n)), Math.round(lerp(13, gy + 1, i / n)), '#1f2128');
  }
  for (const [gx, gy] of globes) {
    for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) { const d = x * x + y * y; if (d <= 5) px(gx + x, gy + y, d >= 3 ? '#3a3a44' : '#ffffff'); }
    px(gx - 1, gy - 1, '#fffbe6');
  }
  g.globalAlpha = 1;
  return c;
})();
function drawLamp(d) {   // ornate cast-iron post topped with a cluster of white globes
  const x = d.x, z = d.z, iron = '#1f2128', ironHi = '#4a4d58';
  poly3([[x - 2, z - 2, 0], [x + 2, z - 2, 0], [x + 2, z - 18, 0], [x - 2, z - 18, 0]], COLORS.shadow);   // long thin shadow
  box3(x - 3, x + 3, z - 3, z + 3, 0, 4, iron, ironHi);               // base
  box3(x - 1, x + 1, z - 1, z + 1, 4, 32, iron);                       // post
  box3(x - 2, x + 2, z - 2, z + 2, 17, 19, iron, ironHi);             // collar
  const [hx, hy] = proj(x, z, 32);
  drawSprite(SPR.lampHead, hx, hy + 2 * CONFIG.pixelSize);
}

function drawPottedTree(d) {   // sidewalk tree in a terracotta pot (the only green in the Plaza)
  const x = d.x, z = d.z;
  drawSpriteC(SPR.shadowM, x + 3, sy(z) + 2);
  box3(x - 5, x + 5, z - 5, z + 5, 0, 8, '#b8613f', '#5a3a24');
  box3(x - 6, x + 6, z - 6, z + 6, 8, 10, '#c97a52', '#4a3020');
  box3(x - 1, x + 1, z - 1, z + 1, 10, 18, '#6b4226');
  const g = ['#2f6b2e', '#3f8a3a', '#5aa64a'];
  fillPoly(ell3(x, z, 10, 8, 20, 12), g[0]);
  fillPoly(ell3(x - 1, z + 1, 8, 6, 23, 12), g[1]);
  fillPoly(ell3(x - 2, z + 2, 5, 4, 26, 10), g[2]);
  if (d.seed % 3 === 0) for (let i = 0; i < 4; i++) pixelAt(x - 5 + i * 3, z - 1 + (i % 2) * 3, 24, '#f7f4ea');   // blossoms
}

// Terracotta planter full of flowers.
function drawPlanter(d) {
  const x = d.x, z = d.z, flowers = ['#ff5a5f', '#f15bb5', '#ffd23f', '#9b5de5', '#ffffff'];
  box3(x - 6, x + 6, z - 4, z + 4, 0, 6, '#b8613f', '#5a3a24');
  for (let i = 0; i < 8; i++) {
    pixelAt(x - 5 + i * 1.5, z - 2 + ((i * 3) % 5), 7, '#3f8a3a');
    if (i % 2 === 0) pixelAt(x - 5 + i * 1.5, z - 2 + ((i * 7) % 5), 9, flowers[(d.seed + i) % flowers.length]);
  }
}

function drawDecor(d, t) {
  const y = sy(d.z);
  if (y < -20 || y - 90 > view.H) return;
  switch (d.type) {
    case 'tree': {
      const spr = SPR['tree_' + (d.pal || 'green')];
      cachedAt(`tree|${d.x}|${d.pal}`, -6, 4, spr.height * CONFIG.pixelSize / CONFIG.heightY + 8, d.z, () => {
        const y0 = sy(0);
        drawSpriteC(SPR.shadowTree, d.x + 4, y0 - 2);
        drawSprite(spr, d.x, y0);
      }, d.x - spr.width - 8, d.x + spr.width + 12);
      break;
    }
    case 'fountain': drawFountain(d.x, d.z, t, 1); break;
    case 'smoker': drawSmoker(d.x, d.z, t); break;
    case 'grill': drawGrill(d.x, d.z, t); break;
    case 'crowd': drawCrowd(d, t); break;
    case 'sidefence': cachedAt(`sf|${d.side}`, -4, 4, 16, d.z, () => drawSideFence({ ...d, z: 0 }), Math.min(sideX(d.side, 10), sideX(d.side, 100)), Math.max(sideX(d.side, 10), sideX(d.side, 100))); break;
    case 'grandFountain': drawGrandFountain(d.x, d.z, t, d.s); break;
    // (x snapped to the art-pixel grid, which drawing does anyway, so identical things share one image)
    case 'lamp': cachedAt(`lamp|${d.x}`, -22, 8, 80, d.z, () => drawLamp({ x: d.x, z: 0 }), d.x - 26, d.x + 26); break;   // only two x positions
    case 'planter': { const x = Math.round(d.x / 2) * 2; cachedAt(`pl|${x}|${d.seed % 5}`, -10, 10, 14, d.z, () => drawPlanter({ ...d, x, z: 0, seed: d.seed % 5 }), x - 12, x + 12); break; }
    case 'pottedTree': { const x = Math.round(d.x / 2) * 2, b = d.seed % 3 === 0 ? 0 : 1; cachedAt(`pt|${x}|${b}`, -14, 14, 40, d.z, () => drawPottedTree({ ...d, x, z: 0, seed: b }), x - 22, x + 22); break; }
    case 'patio': { const x = Math.round(d.x / 2) * 2; cachedAt(`pa|${x}|${d.seed % 4}`, -16, 16, 32, d.z, () => drawPatio({ ...d, x, z: 0, seed: d.seed % 4 }), x - 22, x + 22); break; }
    case 'jogside': {   // joggers running in place along the sidewalk
      drawSpriteC(SPR.shadowS, d.x, y + 1);
      drawSprite(Math.floor(t * 8 + d.phase) % 2 ? SPR.joggerB : SPR.joggerA, d.x, y - (Math.floor(t * 8 + d.phase) % 2) * CONFIG.pixelSize);
      break;
    }
    default: drawSprite(SPR.bush, d.x, y);
  }
}

// Ellipse in the ground plane at height h, projected.
function ell3(x, z, rx, rz, h, n = 16) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push(proj(x + Math.cos(a) * rx, z + Math.sin(a) * rz, h));
  }
  return pts;
}
function pixelAt(x, z, h, color) {
  const [px, py] = proj(x, z, h);
  pix.fillStyle = color;
  pix.fillRect(Math.round(bx(px)), Math.round(by(py)), 1, 1);
}

// Stone basin, pedestal and animated jets.
function fountainPart(x, z, t, s, part) {
  const top = 14 * s + 2;
  if (part === 'lower') {
    fillPoly(ell3(x, z - 3, 17 * s, 11 * s, 0), COLORS.shadow);
    fillPoly(ell3(x, z, 16 * s, 10 * s, 0), shade(COLORS.limestone, 0.7));
    fillPoly(ell3(x, z, 16 * s, 10 * s, 5), COLORS.limestone);
    fillPoly(ell3(x, z, 13 * s, 8 * s, 5), COLORS.water);
  } else if (part === 'ripples') {
    for (let i = 0; i < 6; i++) {
      const r = ((t * 8 + i * 3) % 12) * s, a = i * 1.7;
      pixelAt(x + Math.cos(a) * r, z + Math.sin(a) * r * 0.6, 5, COLORS.waterLight);
    }
  } else if (part === 'upper') {
    box3(x - 2 * s, x + 2 * s, z - 2 * s, z + 2 * s, 5, top, COLORS.limestone);
    fillPoly(ell3(x, z, 5 * s, 3.5 * s, top), COLORS.water);
  } else if (part === 'spray') {
    const N = 10;
    for (let i = 0; i < N; i++) {
      const ph = (t * 1.3 + i / N) % 1, a = (i / N) * Math.PI * 2, r = (3 + ph * 9) * s;
      pixelAt(x + Math.cos(a) * r, z + Math.sin(a) * r * 0.7, top + Math.sin(Math.PI * ph) * 9 * s, COLORS.waterLight);
    }
    for (let k = 0; k < 3; k++) pixelAt(x, z, top + 2 + k * 3 + ((t * 20) % 3), '#ffffff');
  }
}
function drawFountain(x, z, t, s) {
  const key = `${x}|${s.toFixed(3)}`;
  cachedAt('fL|' + key, -3 - 11 * s - 2, 11 * s + 2, 8, z, () => fountainPart(x, 0, 0, s, 'lower'), x - 20 * s - 6, x + 20 * s + 6);
  if (gfxHigh()) fountainPart(x, z, t, s, 'ripples');
  cachedAt('fU|' + key, -4 * s - 3, 4 * s + 3, 14 * s + 6, z, () => fountainPart(x, 0, 0, s, 'upper'), x - 8 * s - 6, x + 8 * s + 6);
  if (gfxHigh()) fountainPart(x, z, t, s, 'spray');
}

function smokePuffs(x, z, h, t) {
  for (let i = 0; i < 4; i++) {
    const ph = (t * 0.6 + i / 4) % 1;
    pix.globalAlpha = 1 - ph;
    pixelAt(x + ph * 6, z + ph * 4, h + ph * 16, COLORS.smoke);
    pixelAt(x + ph * 6 + 2, z + ph * 4, h + ph * 16, COLORS.smoke);
  }
  pix.globalAlpha = 1;
}

function drawSmoker(x, z, t) {
  drawSpriteC(SPR.shadowM, x, sy(z) + 2);
  for (const lx of [-6, 5]) box3(x + lx, x + lx + 1, z - 1, z + 1, 0, 6, PAL.k);
  box3(x - 12, x - 8, z - 3, z + 3, 5, 11, '#2b2b35', '#45454f');   // firebox
  box3(x - 8, x + 8, z - 4, z + 4, 6, 14, '#2b2b35', '#45454f');    // barrel
  box3(x + 5, x + 7, z - 1, z + 1, 14, 24, '#2b2b35');              // stack
  smokePuffs(x + 6, z, 25, t);
}

function drawGrill(x, z, t) {
  drawSpriteC(SPR.shadowM, x, sy(z) + 2);
  box3(x - 14, x - 7, z - 3, z + 3, 0, 6, COLORS.flagRed, '#ffffff');   // cooler
  for (const lx of [-3, 2]) box3(x + lx, x + lx + 1, z - 1, z + 1, 0, 6, PAL.k);
  box3(x - 4, x + 4, z - 4, z + 4, 6, 12, '#2b2b35', '#45454f');      // kettle
  for (const lx of [9, 20]) box3(x + lx, x + lx + 1, z - 4, z - 2, 0, 9, '#9aa0a8');
  box3(x + 8, x + 22, z - 5, z + 5, 9, 11, '#f4f1ea');                // folding table
  smokePuffs(x, z, 13, t);
}

function drawCrowd(d, t) {
  const ps = CONFIG.pixelSize;
  if (!d.folks) {   // positions are fixed: work them out once
    d.folks = [];
    for (let i = 0; i < d.n; i++) d.folks.push({ i, ox: (hash(d.seed, i) - 0.5) * 30, oz: (hash(d.seed, i + 9) - 0.5) * 26 });
    d.folks.sort((a, b) => b.oz - a.oz);
  }
  for (const f of d.folks) {
    const y = sy(d.z + f.oz);
    const jump = Math.floor(t * 4 + f.i * 1.7) % 3 === 0 ? ps * 2 : 0;   // cheering
    drawSpriteC(SPR.shadowS, d.x + f.ox, y + 1);
    drawSprite(f.i % 2 ? SPR.crowdG : SPR.crowdR, d.x + f.ox, y - jump);
  }
}

// Crossing signals at both curbs; lights flash from the bell until the car is past.
function drawCrossing(tr, t) {
  if (!tr.car) return;   // bonus-course rails have no streetcar
  const y = sy(tr.z);
  if (y < -10 || y - 60 > view.H) return;
  const car = tr.car;
  const gone = car.active && (car.dir > 0 ? car.x > view.W + 90 : car.x < -90);
  const flashing = car.warned && !gone;
  const blink = Math.floor(t * 4) % 2 === 0;
  for (const side of [-1, 1]) {
    const x = sideX(side, 114), z = tr.z - 12;
    box3(x - 1, x + 1, z - 1, z + 1, 0, 34, '#e0e0e0');
    line3([x - 6, z, 28], [x + 6, z, 36], '#ffffff');
    line3([x - 6, z, 36], [x + 6, z, 28], '#ffffff');
    box3(x - 5, x - 2, z - 1, z + 1, 20, 23, flashing && blink ? COLORS.bad : '#5a2a2a');
    box3(x + 2, x + 5, z - 1, z + 1, 20, 23, flashing && !blink ? COLORS.bad : '#5a2a2a');
  }
}

function drawStreetcar(o) {
  if (o.x + o.w / 2 < -40 || o.x - o.w / 2 > view.W + 40) return;
  const x0 = o.x - o.w / 2, x1 = o.x + o.w / 2, z0 = o.z - o.h / 2, z1 = o.z + o.h / 2;
  poly3([[x0, z0 - 6, 0], [x1, z0 - 6, 0], [x1, z1 - 6, 0], [x0, z1 - 6, 0]], COLORS.shadow);
  box3(x0, x1, z0, z1, 3, 30, COLORS.streetcar, shade(COLORS.streetcar, 1.2));
  poly3([[x0, z0, 6], [x1, z0, 6], [x1, z0, 10], [x0, z0, 10]], COLORS.streetcarAccent);
  poly3([[x0 + 6, z0, 15], [x1 - 6, z0, 15], [x1 - 6, z0, 26], [x0 + 6, z0, 26]], COLORS.carGlass);
  for (let xx = x0 + 24; xx < x1 - 12; xx += 24) poly3([[xx, z0, 15], [xx + 3, z0, 15], [xx + 3, z0, 26], [xx, z0, 26]], COLORS.streetcar);
  const head = o.dir > 0 ? x1 - 8 : x0 + 4;
  poly3([[head, z0, 11], [head + 4, z0, 11], [head + 4, z0, 14], [head, z0, 14]], COLORS.perfect);
  box3(o.x - 12, o.x + 12, o.z - 5, o.z + 5, 30, 33, '#9aa0a8');
  line3([o.x - 8, o.z, 33], [o.x, o.z, 44], PAL.k);
  line3([o.x, o.z, 44], [o.x + 8, o.z, 33], PAL.k);
}

// Drifting BBQ smoke cloud (drawn over the world, partly hides the road).
function drawSmoke() {
  for (const s of game.smokes) {
    const age = s.max - s.life;
    const grow = 0.6 + 0.6 * (age / s.max);
    pix.globalAlpha = clamp(Math.min(age / 0.6, s.life / 0.8), 0, 1) * 0.8;
    for (let k = 0; k < 6; k++) {
      const [px, py] = proj(s.x + (hash(s.seed, k) - 0.5) * 60 * grow, s.z + (hash(s.seed, k + 7) - 0.5) * 34 * grow, 18);
      const r = (16 + hash(s.seed, k + 3) * 14) * grow;
      const pts = [];
      for (let i = 0; i < 14; i++) { const a = (i / 14) * Math.PI * 2; pts.push([px + Math.cos(a) * r, py + Math.sin(a) * r * 0.75]); }
      fillPoly(pts, k % 2 ? COLORS.smoke : COLORS.smokeDark);
    }
  }
  pix.globalAlpha = 1;
}

function drawCarBody(o) { drawObstacle({ ...o, type: 'carBody' }, 0); }
function drawObstacle(o, t) {
  const y = sy(o.z);
  if (y < -80 || y > view.H + 80) return;
  const ps = CONFIG.pixelSize;
  switch (o.type) {
    case 'fountain':   // bonus-course fountain in the road (jump it)
      if (theme().plazas) drawGrandFountain(o.x, o.z, t, 1.2); else drawFountain(o.x, o.z, t, 1.6);
      break;
    case 'traffic':
    case 'car': {
      if (o.pull && o.pull.state !== 'done') {   // backing out: drawn live while it moves, "!" before
        drawCrossCar(o);
        if (o.pull.state === 'wait' && (o.z - game.dist) / Math.max(game.speed, 1) < CONFIG.pulloutWarn) drawSprite(SPR.bang, o.x + Math.round(Math.sin(t * 15)) * ps, y - 30);
        break;
      }
      if (o.cross) { cachedAt(`xcar|${o.x}|${o.color}|${o.w}|${o.h}`, -o.h / 2 - 8, o.h / 2 + 2, 30, o.z, () => drawCrossCar({ ...o, z: 0 }), o.x - o.w / 2 - 8, o.x + o.w / 2 + 8); break; }
      const cx = Math.round(o.x / 2) * 2;
      cachedAt(`car|${cx}|${o.color}|${o.w}|${o.h}`, -o.h / 2 - 8, o.h / 2 + 2, 30, o.z, () => drawCarBody({ ...o, x: cx, z: 0 }), cx - o.w / 2 - 8, cx + o.w / 2 + 8);
      break;
    }
    case 'carBody': {   // (only used by the cache above)
      const x0 = o.x - o.w / 2, x1 = o.x + o.w / 2, z0 = o.z - o.h / 2, z1 = o.z + o.h / 2;
      poly3([[x0 - 2, z0 - 6, 0], [x1 + 2, z0 - 6, 0], [x1 + 2, z1 - 6, 0], [x0 - 2, z1 - 6, 0]], COLORS.shadow);
      for (const zw of [z1 - 14, z0 + 12]) {
        box3(x0 - 1, x0 + 5, zw - 6, zw + 6, 0, 8, COLORS.tire);
        box3(x1 - 5, x1 + 1, zw - 6, zw + 6, 0, 8, COLORS.tire);
      }
      box3(x0, x1, z0, z1, 4, 16, o.color);
      for (const lx of [x0 + 3, x1 - 9]) poly3([[lx, z0, 10], [lx + 6, z0, 10], [lx + 6, z0, 13], [lx, z0, 13]], COLORS.tail);
      box3(x0 + 4, x1 - 4, z0 + 18, z1 - 16, 16, 27, COLORS.carGlass, shade(o.color, 1.2));
      break;
    }
    case 'dog':
    case 'fan': {
      const base = y + o.h / 2;
      drawSpriteC(SPR.shadowM, o.x, base - 1);
      if (o.sit) {   // Dog Whisperer: sitting, tail up, little heart
        drawSprite(o.dir > 0 ? SPR.dogSit : SPR.dogSit_L, o.x, base);
        drawSprite(SPR.heart, o.x + o.dir * 4, base - 20 - Math.round(Math.abs(Math.sin(t * 3))) * ps);
        break;
      }
      const run = o.active && Math.floor(o.anim / Math.PI) % 2 === 1;
      drawSprite(SPR[o.type + (run ? 'B' : 'A') + (o.dir > 0 ? '' : '_L')], o.x, base);
      if (!o.active) {   // telegraph before it bolts
        drawSprite(SPR.bang, o.x + Math.round(Math.sin(t * 15)) * ps, base - (o.type === 'fan' ? 30 : 18));
      }
      break;
    }
    case 'cone':
      drawSpriteC(SPR.shadowS, o.x, y + 3);
      drawSprite(SPR.cone, o.x, y + o.h / 2);
      break;
    case 'jogger': {
      const base = y + o.h / 2;
      drawSpriteC(SPR.shadowS, o.x, base - 1);
      drawSprite(Math.floor(o.anim) % 2 ? SPR.joggerB : SPR.joggerA, o.x, base);
      break;
    }
    case 'median': {
      const x0 = o.x - o.w / 2, x1 = o.x + o.w / 2;
      cachedAt(`med|${o.x}|${o.w}|${o.h}|${theme().name}`, -o.h / 2 - 2, o.h / 2 + 2, 6, o.z, () => {
        box3(x0, x1, -o.h / 2, o.h / 2, 0, 3, COLORS.limestone, theme().ground.grass);
        if (theme().paved) for (let i = 0; i < 18; i++) {   // flower bed
          const fz = -o.h / 2 + 5 + (i * 37 % (o.h - 10)), fx = x0 + 4 + (i * 13 % (o.w - 8));
          pixelAt(fx, fz, 4, ['#ff5a5f', '#ffd23f', '#f15bb5', '#ffffff', '#9b5de5'][i % 5]);
        }
      }, x0 - 4, x1 + 4);
      if (theme().plazas) drawGrandFountain(o.x, o.z, t, 0.75); else drawFountain(o.x, o.z, t, 0.9);
      break;
    }
    case 'streetcar':
      drawStreetcar(o);
      break;
    case 'skater': {
      const base = y + o.h / 2;
      drawSpriteC(SPR.shadowM, o.x, base - 2);
      drawSprite(SPR.skater, o.x, base);
      break;
    }
    case 'barrier': {   // striped sawhorse (bonus course)
      const x0 = o.x - o.w / 2, x1 = o.x + o.w / 2, z = o.z;
      poly3([[x0, z - 6, 0], [x1, z - 6, 0], [x1, z, 0], [x0, z, 0]], COLORS.shadow);
      for (const lx of [x0 + 5, x1 - 5]) box3(lx - 2, lx + 2, z - 3, z + 3, 0, 10, COLORS.post);
      box3(x0, x1, z - 2, z + 2, 10, 18, COLORS.barrier);
      for (let sx = x0 + 4; sx < x1 - 8; sx += 16) {
        poly3([[sx, z - 2, 10], [sx + 8, z - 2, 10], [sx + 8, z - 2, 18], [sx, z - 2, 18]], COLORS.barrierStripe);
      }
      break;
    }
  }
}

// Wedge ramp with hazard stripes (bonus course).
function drawRamp(r) {
  const x0 = r.x - r.w / 2, x1 = r.x + r.w / 2, z0 = r.z - r.h / 2, z1 = r.z + r.h / 2, H = 12;
  if (sy(z0) < -20 || sy(z1) > view.H + 40) return;
  const cx = view.W / 2;
  if (x1 < cx) poly3([[x1, z0, 0], [x1, z1, 0], [x1, z1, H]], shade(COLORS.ramp, 0.65));
  else if (x0 > cx) poly3([[x0, z0, 0], [x0, z1, 0], [x0, z1, H]], shade(COLORS.ramp, 0.65));
  const n = 5;
  for (let i = 0; i < n; i++) {
    const za = lerp(z0, z1, i / n), zb = lerp(z0, z1, (i + 1) / n);
    poly3([[x0, za, H * i / n], [x1, za, H * i / n], [x1, zb, H * (i + 1) / n], [x0, zb, H * (i + 1) / n]],
      i % 2 ? COLORS.rampStripe : COLORS.ramp);
  }
}

// Bonus targets: a city object plus a floating bullseye until it's hit.
function drawTarget(tg, t) {
  const x = sideX(tg.side, tg.lx), y = sy(tg.z), z = tg.z;
  if (y < -10 || y - 70 > view.H) return;
  if (!tg.hit) {   // bright pulsing ring on the ground: stands out on every palette
    const pulse = 0.5 + 0.5 * Math.sin(t * 6 + z);
    pix.globalAlpha = 0.6; pix.fillStyle = PAL.k; ringPixels(x, z, 15 + pulse * 2, 11 + pulse * 1.5);
    pix.globalAlpha = 0.95; pix.fillStyle = '#fff7c2'; ringPixels(x, z, 14 + pulse * 2, 10 + pulse * 1.5);
    pix.globalAlpha = 1;
  }
  switch (tg.kind) {
    case 'mailbox':
      box3(x - 1.5, x + 1.5, z - 1.5, z + 1.5, 0, 12, COLORS.post);
      box3(x - 5.5, x + 5.5, z - 7, z + 7, 12, 21, '#3a5a8c', '#5a7fb8');
      if (tg.hit) box3(x + 5, x + 6.5, z - 2, z + 3, 15, 26, COLORS.bad);
      break;
    case 'sign': {   // sidewalk sign board facing the street
      const col = ['#d64545', '#2f9e6b', '#3a7bd5', '#e8a33d'][(hash(z | 0, 3) * 4) | 0];
      if (!tg.hit) {
        for (const pz of [z - 8, z + 8]) box3(x - 1, x + 1, pz - 1, pz + 1, 0, 24, '#4a4d55');
        poly3([[x, z - 10, 12], [x, z + 10, 12], [x, z + 10, 25], [x, z - 10, 25]], col);
        for (let i = 0; i < 4; i++) poly3([[x, z - 7 + i * 4, 18], [x, z - 5 + i * 4, 18], [x, z - 5 + i * 4, 20], [x, z - 7 + i * 4, 20]], '#ffffff');
      } else {   // knocked flat
        const out = sideX(tg.side, tg.lx - 13);
        poly3([[x, z - 10, 0], [out, z - 10, 0], [out, z + 10, 0], [x, z + 10, 0]], col);
      }
      break;
    }
    case 'newsstand':
      box3(x - 6.5, x + 6.5, z - 9, z + 9, 0, 19, '#2f6b4f', tg.hit ? '#9fd3a8' : '#3f8a63');
      poly3([[x - 4, z - 7, 6], [x + 4, z - 7, 6], [x + 4, z - 7, 13], [x - 4, z - 7, 13]], '#cfe9f7');
      for (let i = 0; i < 3; i++) rectL(...proj(x - 3 + i * 3, z - 7, 9), 2, 2, PAL.e);
      break;
    case 'smoker': drawSmoker(x, z, t); break;
    case 'fountain': drawFountain(x, z, t, 0.75); break;
    default:
      drawSpriteC(SPR.shadowS, x, y + 1);
      drawSprite(SPR.target, x, y, tg.hit ? tg.side * Math.PI / 2 : 0);
  }
}
function drawTargetRings(t) {
  for (const tg of game.targets) {
    if (tg.hit || !tg.kind) continue;
    const x = sideX(tg.side, tg.lx), y = sy(tg.z);
    if (y < -10 || y - 70 > view.H) continue;
    const [rx, ry] = proj(x, tg.z, 34 + (Math.sin(t * 5 + tg.z) > 0 ? CONFIG.pixelSize : 0));
    drawSprite(SPR.ring, rx, ry);
  }
}

// Big gold marker over every subscriber still waiting for a paper. It sits
// above the roof, so it's the first thing of the house to scroll on screen;
// while the house is still above the HUD it peeks out right under it.
function drawSubMarkers(t) {
  const mh = SPR.marker.height * CONFIG.pixelSize, pinY = view.safeTop + CONFIG.markerMinY + mh;
  const pinned = { '-1': null, 1: null };   // while still above the screen, only the next one per side is pinned
  for (const h of game.houses) {
    if (!canDeliver(h) || h.passed) continue;
    const st = HOUSE_STYLES[h.style];
    const top = h.wallH + (st.roof === 'flat' || st.roof === 'terrace' ? 6 : st.roofH);
    const [mx, my] = proj(sideX(h.side, 66), h.z + h.len / 2, top + 16);
    if (my < -CONFIG.markerLookAhead || my > view.H + 10) continue;
    if (my < pinY) { if (!pinned[h.side] || h.z < pinned[h.side][0].z) pinned[h.side] = [h, mx]; continue; }
    drawMarker(mx, my, t, h.z);
  }
  for (const k in pinned) if (pinned[k]) drawMarker(pinned[k][1], pinY, t, pinned[k][0].z);
}
function drawMarker(x, y, t, seed) {
  const bob = Math.sin(t * 5 + seed) > 0 ? CONFIG.pixelSize * 2 : 0;
  pix.globalAlpha = 0.55 + 0.3 * Math.sin(t * 6 + seed);   // soft light halo so it reads on any palette
  drawSprite(SPR.markerGlow, x, y - bob + CONFIG.pixelSize);
  pix.globalAlpha = 1;
  drawSprite(SPR.marker, x, y - bob);
}

// Westport string lights along the sidewalks, twinkling.
function drawLights(t) {
  const colors = ['#ffd76a', '#ff8c42', '#ff5a5f', '#9fd3f0'];
  for (const ln of game.lights) {
    const x = sideX(ln.side, 108);
    ln.posts.forEach((za, i) => {
      if (sy(za) < -60 || sy(za + 60) > view.H + 20) return;
      box3(x - 1, x + 1, za - 1, za + 1, 0, 30, '#4a4d55');
      if (ln.posts[i + 1] !== za + 60) return;   // no string across a gap where a post was left out
      for (let f = 0.1; f < 1; f += 0.15) {
        const z = za + f * 60, hh = 30 - Math.sin(Math.PI * f) * 7;
        const c = colors[((za / 60 + f * 7) | 0) % colors.length];
        pix.globalAlpha = hash((z | 0) + Math.floor(t * 3), 1) < 0.15 ? 0.4 : 1;
        pixelAt(x, z, hh, c);
      }
      pix.globalAlpha = 1;
    });
  }
}

function drawPatio(d) {
  const col = ['#d64545', '#2f9e6b', '#e8a33d', '#3a7bd5'][d.seed % 4];
  box3(d.x - 1, d.x + 1, d.z - 1, d.z + 1, 0, 12, '#4a4d55');
  box3(d.x - 6, d.x + 6, d.z - 6, d.z + 6, 9, 11, '#f4f1ea');
  for (const ox of [-9, 8]) box3(d.x + ox, d.x + ox + 2, d.z - 2, d.z + 2, 0, 7, '#6b5440');
  fillPoly(ell3(d.x, d.z, 12, 9, 22, 8), col);
  fillPoly(ell3(d.x, d.z, 6, 4, 23, 8), shade(col, 1.25));
}

// Picket fence along the lot line between two houses.
function drawSideFence(d) {
  const z = d.z, X = (lx) => sideX(d.side, lx);
  for (let lx = 18; lx <= 92; lx += 6) box3(X(lx) - 1, X(lx) + 1, z - 1, z + 1, 0, 12, COLORS.fence);
  for (const hh of [4, 9]) poly3([[X(18), z, hh], [X(92), z, hh], [X(92), z, hh + 2], [X(18), z, hh + 2]], shade(COLORS.fence, 0.85));
}

// Parked car turned across the road (bonus course jump).
function drawCrossCar(o) {
  const x0 = o.x - o.w / 2, x1 = o.x + o.w / 2, z0 = o.z - o.h / 2, z1 = o.z + o.h / 2;
  poly3([[x0 - 2, z0 - 6, 0], [x1 + 2, z0 - 6, 0], [x1 + 2, z1 - 6, 0], [x0 - 2, z1 - 6, 0]], COLORS.shadow);
  for (const xw of [x0 + 10, x1 - 16]) {
    box3(xw, xw + 8, z0 - 1, z0 + 4, 0, 8, COLORS.tire);
    box3(xw, xw + 8, z1 - 4, z1 + 1, 0, 8, COLORS.tire);
  }
  box3(x0, x1, z0, z1, 4, 16, o.color);
  box3(x0 + 18, x1 - 16, z0 + 3, z1 - 3, 16, 27, COLORS.carGlass, shade(o.color, 1.2));
  poly3([[x0 + 22, z0 + 3, 18], [x1 - 20, z0 + 3, 18], [x1 - 20, z0 + 3, 25], [x0 + 22, z0 + 3, 25]], shade(COLORS.carGlass, 1.4));
}

function drawBike(_, t) {
  if (bike.invuln > 0 && Math.floor(t * 12) % 2) return;   // blink while invincible
  const lift = bike.h * CONFIG.heightY;
  drawSpriteC(SPR.playerGlow, bike.x, view.bikeY - 6);           // light pool: easy to track at speed
  drawSpriteC(SPR.playerShadow, bike.x + 3, view.bikeY + 4 + Math.min(lift * 0.15, 4));
  const pedal = !bike.crashed && bike.airT <= 0 && Math.floor(game.dist / 22) % 2 === 1;
  const steady = hasModel('cruiser') ? CONFIG.cruiserLean : 1;
  const wob = bike.wobble > 0 ? Math.sin(t * 38) * 0.35 * bike.wobble / CONFIG.secondWindWobble : 0;   // crash save
  const lean = Math.round(((clamp(bike.vx * CONFIG.leanPerSpeed, -CONFIG.maxLean, CONFIG.maxLean) + wob) * steady) / 0.1) * 0.1;
  const looks = SPR.bikeLooks, li = looks.length ? Math.floor(t / CONFIG.paintCycleTime) % looks.length : -1, lk = looks[li];
  if (looks.length > 1 && li !== game.lookIdx) {   // CHAMELEON switching looks: a puff of the new colors
    if (game.lookIdx !== undefined && !bike.crashed) for (const c of lk.spark) burst(bike.x, game.dist + 30, c, 5, 120);
    game.lookIdx = li;
  }
  if (lk) { pix.globalAlpha = 0.75 + 0.25 * Math.sin(t * 4); drawSpriteC(lk.glow, bike.x, view.bikeY - 6); pix.globalAlpha = 1; }
  const anim = lk && lk.anim[Math.floor(t * 10) % lk.anim.length];
  drawSprite(anim ? anim[pedal ? 1 : 0] : pedal ? SPR.riderBigB : SPR.riderBigA, bike.x, view.bikeY + PLAYER.hl - lift, bike.crashed ? bike.spin : lean);
  if (lk && !bike.crashed) drawLegendFx(t, bike.x, view.bikeY - lift, lk.spark);
  drawPowerFx(t, bike.x, view.bikeY - lift);
}

// Papers fly flat and straight sideways; the shadow shows where they are.
function drawFlyingPaper(p) {
  const x = sideX(p.side, p.lx);
  drawSpriteC(SPR.shadowS, x, sy(p.z));
  const [px, py] = proj(x, p.z, p.h);
  drawPaperAt(px, py, p.rot);
}

function drawParticles() {
  for (const p of game.particles) {
    pix.globalAlpha = clamp(p.life / p.max, 0, 1);
    pix.fillStyle = p.color;
    const [x, y] = proj(p.x, p.z, p.h);
    const s = p.size > 3 ? 2 : 1;
    pix.fillRect(Math.round(bx(x)), Math.round(by(y)), s, s);
  }
  pix.globalAlpha = 1;
}

// Debug overlay (triple-tap the score, or H): every hitbox at paper height,
// plus the path of each paper. gold = mailbox, green = porch, blue = rest of
// a subscriber's property, red = windows, white = props / bonus targets.
function drawHitAreas() {
  const hgt = CONFIG.throwHeight, FRONT = L.sidewalkX0;
  const outline = (side, lx0, lx1, z0, z1, color) => {
    const c = [[lx0, z0], [lx1, z0], [lx1, z1], [lx0, z1]].map(([lx, z]) => proj(sideX(side, lx), z, hgt));
    for (let i = 0; i < 4; i++) lineL(c[i], c[(i + 1) % 4], color);
  };
  for (const h of game.houses) {
    if (h.scenery || sy(h.propZ0) < -40 || sy(h.propZ1) > view.H + 40) continue;
    const zn = hitZones(h);
    if (h.sub) outline(h.side, 4, FRONT, zn.property[0], zn.property[1], COLORS.debugProperty);
    outline(h.side, L.wallX, L.stepsX, zn.porch[0], zn.porch[1], COLORS.good);
    if (h.sub) zn.windows.forEach(([lo, hi]) => outline(h.side, L.wallX - 3, L.wallX + 2, lo, hi, COLORS.bad));
    else windowHitZones(h).forEach(([lo, hi], i) => { if (!h.windows[i]) outline(h.side, L.wallX - 6, L.wallX + 4, lo, hi, COLORS.glass); });   // easy non-subscriber windows
    outline(h.side, zn.mailboxX[0], zn.mailboxX[1], zn.mailbox[0], zn.mailbox[1], COLORS.perfect);
    if (!h.sub) for (const pr of h.props) if (!pr.knocked) outline(h.side, pr.lx - pr.hw, pr.lx + pr.hw, pr.z - pr.hz - 3, pr.z + pr.hz + 3, '#ffffff');
  }
  for (const t of game.targets) if (!t.hit) { const [x0, x1, z0, z1] = targetBox(t); outline(t.side, x0, x1, z0, z1, '#ffffff'); }
  for (const r of game.ramps) {   // ramp footprint
    const c = [[r.x - r.w / 2, r.z - r.h / 2], [r.x + r.w / 2, r.z - r.h / 2], [r.x + r.w / 2, r.z + r.h / 2], [r.x - r.w / 2, r.z + r.h / 2]].map(([x, z]) => proj(x, z, 0));
    for (let i = 0; i < 4; i++) lineL(c[i], c[(i + 1) % 4], COLORS.good);
  }
  for (const d of debug.blockers) {   // decorations sitting on a scoring target (should never happen)
    const b = propBox(d), c = [[b.x - b.rx, d.z - b.rz], [b.x + b.rx, d.z - b.rz], [b.x + b.rx, d.z + b.rz], [b.x - b.rx, d.z + b.rz]].map(([x, z]) => proj(x, z, 0));
    for (let i = 0; i < 4; i++) lineL(c[i], c[(i + 1) % 4], COLORS.bad);
  }

  // Paper paths: live papers in white, finished ones end in their outcome color.
  const OUTCOME = { mailbox: COLORS.perfect, porch: COLORS.good, property: COLORS.debugProperty, window: COLORS.bad, wall: COLORS.bad };
  const path = (side, pts, color) => {
    for (let i = 1; i < pts.length; i++) {
      lineL(proj(sideX(side, pts[i - 1][0]), pts[i - 1][1], hgt), proj(sideX(side, pts[i][0]), pts[i][1], hgt), color);
    }
  };
  for (const p of game.flying) path(p.side, p.trail, '#ffffff');
  for (const tr of game.trails) {
    const col = OUTCOME[tr.outcome] || '#9aa0a8';
    path(tr.side, tr.pts, col);
    const [ex, ez] = tr.pts[tr.pts.length - 1];
    const [cx, cy] = proj(sideX(tr.side, ex), ez, hgt);
    lineL([cx - 4, cy - 4], [cx + 4, cy + 4], col);
    lineL([cx - 4, cy + 4], [cx + 4, cy - 4], col);
  }
}

// --- Screen-space overlays (full resolution) ---
const popCache = new Map();
function popImage(p) {
  const key = `${p.size}|${p.color}|${p.text}`;
  let c = popCache.get(key);
  if (!c) {
    const font = `${Math.round(p.size * 0.62)}px ${FONT}`;
    ctx.font = font;
    const w = Math.ceil(ctx.measureText(p.text).width) + 10, hgt = Math.ceil(p.size * 0.62 * 1.6) + 10;
    c = makeCanvas(w, hgt);
    const g = c.getContext('2d');
    g.font = font; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
    g.lineWidth = 4; g.strokeStyle = PAL.k; g.strokeText(p.text, w / 2, hgt / 2);
    g.fillStyle = p.color; g.fillText(p.text, w / 2, hgt / 2);
    popCache.set(key, c);
    if (popCache.size > 200) popCache.delete(popCache.keys().next().value);
  }
  return c;
}
function drawPops() {
  for (const p of game.pops) {
    const k = p.life / p.max;
    const scale = k > 0.85 ? 1 + (k - 0.85) * 3 : 1;   // little pop on spawn
    const img = popImage(p), w = img.width * scale, hgt = img.height * scale;
    ctx.globalAlpha = clamp(k * 1.6, 0, 1);
    ctx.drawImage(img, Math.round(p.x - w / 2), Math.round(p.y - hgt / 2), Math.round(w), Math.round(hgt));
  }
  ctx.globalAlpha = 1;
}

function drawFlash() {
  if (game.flash <= 0) return;
  ctx.save();
  ctx.globalAlpha = Math.min(0.5, game.flash);
  ctx.strokeStyle = game.flashColor;
  ctx.lineWidth = 16;
  ctx.strokeRect(0, 0, view.W, view.H);
  ctx.restore();
}

const textCache = new Map();
function textShadowed(text, x, y, color) {
  const font = ctx.font, base = ctx.textBaseline, key = `${font}|${base}|${color}|${text}`;
  let e = textCache.get(key);
  if (!e) {
    const size = parseFloat((/(\d+(?:\.\d+)?)px/.exec(font) || [0, 10])[1]);
    const w = ctx.measureText(text).width, hgt = Math.ceil(size * 1.6) + 6;
    const oy = base === 'top' ? 2 : base === 'middle' ? Math.round(hgt / 2) - 1 : base === 'bottom' ? hgt - 4 : Math.ceil(size * 1.2) + 2;
    const c = makeCanvas(Math.ceil(w) + 4, hgt), g = c.getContext('2d');
    g.font = font; g.textBaseline = base; g.textAlign = 'left';
    g.fillStyle = PAL.k; g.fillText(text, 2, oy + 2);
    g.fillStyle = color; g.fillText(text, 0, oy);
    e = { c, w, oy };
    textCache.set(key, e);
    if (textCache.size > 400) textCache.delete(textCache.keys().next().value);
  }
  const al = ctx.textAlign, ax = al === 'center' ? e.w / 2 : al === 'right' || al === 'end' ? e.w : 0;
  ctx.drawImage(e.c, Math.round(x - ax), Math.round(y - e.oy));
  return e.w;
}

const hudFade = { c: null, h: 0, w: 0 };
const hudCache = { c: null, key: '' };
function drawHUD() {
  const top = view.safeTop, st = game.stats;
  const key = `${view.W}|${top}|${game.score}|${wallet}|${game.coinBump > 0}|${game.week}|${game.day}|${st.deliveries}|${st.subs}|${game.phase !== 'route'}|${comboMult()}|${curRider().skill}|${game.secondWind > 0}|${shop.equipped.bike}|${bikeModel()}|${debug.hitAreas}|${debug.warnings}|${game.lives}`;
  if (key !== hudCache.key) {   // redraw the HUD image only when something on it changed
    const hgt = Math.ceil(top + 100);
    if (!hudCache.c || hudCache.c.width !== view.W || hudCache.c.height !== hgt) hudCache.c = makeCanvas(view.W, hgt);
    const real = ctx;
    ctx = hudCache.c.getContext('2d');
    ctx.clearRect(0, 0, view.W, hgt);
    try { drawHUDStatic(top); } finally { ctx = real; }
    hudCache.key = key;
  }
  ctx.drawImage(hudCache.c, 0, 0);
  drawPowerHUD(top);   // countdown bar: live
  if (debug.hitAreas) {
    ctx.textAlign = 'center';
    ctx.font = `8px ${FONT}`;
    textShadowed(perfLabel(), view.W / 2, top + 90, perf.fps < 45 ? COLORS.bad : COLORS.good);   // frame meter
    if (perf.tiltLabel) textShadowed(perf.tiltLabel, view.W / 2, top + 102, COLORS.glass);   // raw lean, level, steering
    ctx.textAlign = 'left';
    const keyCols = [['MAILBOX', COLORS.perfect], ['PORCH', COLORS.good], ['PROPERTY', COLORS.debugProperty], ['SUB WIN', COLORS.bad], ['WINDOW', COLORS.glass], ['TARGET', '#ffffff']];
    let kx = 8;
    for (const [label, col] of keyCols) kx += textShadowed(label, kx, view.H - 10, col) + 12;
  }
}
function drawHUDStatic(top) {
  const fh = Math.ceil(top + 84);
  if (!hudFade.c || hudFade.h !== fh || hudFade.w !== view.W) {   // subtle dark fade so the score reads over the street (built once)
    const c = makeCanvas(view.W, fh), g = c.getContext('2d'), fade = g.createLinearGradient(0, 0, 0, fh);
    fade.addColorStop(0, 'rgba(10,12,22,0.62)');
    fade.addColorStop(0.6, 'rgba(10,12,22,0.3)');
    fade.addColorStop(1, 'rgba(10,12,22,0)');
    g.fillStyle = fade; g.fillRect(0, 0, view.W, fh);
    Object.assign(hudFade, { c, h: fh, w: view.W });
  }
  ctx.drawImage(hudFade.c, 0, 0);

  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.font = `20px ${FONT}`;
  const sw = textShadowed(String(game.score), 12, top + 32, '#fff');
  const cx = 12 + sw + 12, cs3 = 3 + (game.coinBump > 0 ? 1 : 0);   // coins, small, next to the score
  ctx.drawImage(SPR.coin, cx, top + 30 - 5 * cs3 + (cs3 > 3 ? 1 : 0), 5 * cs3, 5 * cs3);
  ctx.font = `10px ${FONT}`;
  if (hudFade.walletN !== wallet) { hudFade.walletN = wallet; hudFade.walletS = wallet.toLocaleString('en-US'); }   // format only when it changes
  textShadowed(hudFade.walletS, cx + 5 * cs3 + 5, top + 30, COLORS.perfect);
  ctx.font = `20px ${FONT}`;
  ctx.font = `8px ${FONT}`;
  const s = game.stats;
  textShadowed(`W${game.week} ${DAY_NAMES[game.day].slice(0, 3)} ${theme().name}  ${s.deliveries}/${s.subs}`, 12, top + 50, '#b8c0cc');

  if (game.phase !== 'route') {
    ctx.textAlign = 'center';
    ctx.font = `10px ${FONT}`;
    textShadowed('BONUS', view.W / 2, top + 30, COLORS.good);
  }
  if (comboMult() > 1) textShadowed(`COMBO x${comboMult().toFixed(1)}`, 12, top + 66, COLORS.perfect);
  drawSkillHUD(top);

  if (debug.hitAreas) {   // label
    ctx.textAlign = 'center';
    ctx.font = `8px ${FONT}`;
    textShadowed(`DEBUG: TRIPLE-TAP SCORE · WARN ${debug.warnings}`, view.W / 2, top + 76, debug.warnings ? COLORS.bad : COLORS.good);
    ctx.textAlign = 'left';
  }

  // Lives (hidden when one crash ends the run)
  if (CONFIG.lives <= 1) return;
  const hw = SPR.heart.width * 2, hh = SPR.heart.height * 2;
  for (let i = 0; i < CONFIG.lives; i++) {
    ctx.globalAlpha = i < game.lives ? 1 : 0.25;
    ctx.drawImage(SPR.heart, view.W - 12 - hw - i * (hw + 4), top + 40, hw, hh);
  }
  ctx.globalAlpha = 1;
}

// Big centred card: day intro, PERFECT DELIVERY!, BONUS COURSE!
function drawBanner() {
  const b = game.banners[0];
  if (!b) return;
  const age = b.max - b.t;
  const a = clamp(Math.min(age / 0.2, b.t / 0.35), 0, 1);
  const pop = age < 0.25 ? 1 + (0.25 - age) * 1.6 : 1;
  const y = view.H * 0.24;
  ctx.save();
  ctx.globalAlpha = a;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `${Math.round(20 * pop)}px ${FONT}`;
  const w = Math.min(view.W - 16, Math.max(ctx.measureText(b.title).width, 200) + 36);
  const extra = b.place ? 18 : 0;
  ctx.fillStyle = PAL.k;
  ctx.fillRect(view.W / 2 - w / 2 - 4, y - 34, w + 8, 72 + extra);
  ctx.fillStyle = '#2a3346';
  ctx.fillRect(view.W / 2 - w / 2, y - 30, w, 64 + extra);
  textShadowed(b.title, view.W / 2, y - 8, b.color);
  if (b.place) {   // neighborhood under the day name
    ctx.font = `11px ${FONT}`;
    textShadowed(b.place, view.W / 2, y + 16, COLORS.perfect);
  }
  ctx.font = `9px ${FONT}`;
  textShadowed(b.sub, view.W / 2, y + 18 + extra, '#ffffff');
  ctx.restore();
}

function drawHint(t) {
  if (game.state !== 'playing' || !isFirstDay() || game.time > CONFIG.graceTime || game.tutorial) return;
  const a = clamp(Math.min((CONFIG.graceTime - game.time) / 0.8, game.time / 0.3), 0, 1);
  ctx.save();
  ctx.globalAlpha = a;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `10px ${FONT}`;
  const lines = [tiltActive() ? 'TILT TO STEER' : 'DRAG TO STEER', 'TAP LEFT/RIGHT TO THROW'];
  const w = Math.max(...lines.map((s) => ctx.measureText(s).width)) + 28;
  const y = view.H * 0.44;
  ctx.fillStyle = PAL.k;
  ctx.fillRect(view.W / 2 - w / 2 - 3, y - 25, w + 6, 50);
  ctx.fillStyle = '#2a3346';
  ctx.fillRect(view.W / 2 - w / 2, y - 22, w, 44);
  ctx.fillStyle = '#fff';
  ctx.fillText(lines[0], view.W / 2, y - 8);
  ctx.fillStyle = COLORS.perfect;
  ctx.fillText(lines[1], view.W / 2, y + 10);

  // Tap-zone labels near the bottom
  ctx.globalAlpha = a * (0.6 + 0.3 * Math.sin(t * 5));
  ctx.font = `10px ${FONT}`;
  const ty = view.H - 26;
  textShadowed('<< TAP', 56, ty, '#fff');
  textShadowed('TAP >>', view.W - 56, ty, '#fff');
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  ctx.fillRect(view.W / 2 - 1, view.bikeY + 40, 2, view.H - view.bikeY - 50);
  ctx.restore();
}


// ---------------------------------------------------------------------
// 9. UI (HTML overlay: title + game over + share)
// ---------------------------------------------------------------------
const ui = {
  overlay: document.getElementById('overlay'),
  title: document.getElementById('screen-title'),
  over: document.getElementById('screen-over'),
  day: document.getElementById('screen-day'),
  pause: document.getElementById('screen-pause'),
  pauseBtn: document.getElementById('pause-btn'),
  resumeBtn: document.getElementById('resume-btn'),
  overTitle: document.getElementById('over-title'),
  retryBtn: document.getElementById('retry-btn'),
  newRunBtn: document.getElementById('newrun-btn'),
  tiltBtn: document.getElementById('tilt-btn'),
  steerMode: document.getElementById('steer-mode'),
  titleBest: document.getElementById('title-best'),
  dayTitle: document.getElementById('day-title'),
  dayPlace: document.getElementById('day-place'),
  dayPerfect: document.getElementById('day-perfect'),
  sumDeliveries: document.getElementById('sum-deliveries'),
  sumMailbox: document.getElementById('sum-mailbox'),
  sumWindows: document.getElementById('sum-windows'),
  sumBonus: document.getElementById('sum-bonus'),
  sumScore: document.getElementById('sum-score'),
  sumSubs: document.getElementById('sum-subs'),
  sumNext: document.getElementById('sum-next'),
  reason: document.getElementById('over-reason'),
  score: document.getElementById('over-score'),
  best: document.getElementById('over-best'),
  reached: document.getElementById('over-reached'),
  newBest: document.getElementById('new-best'),
  share: document.getElementById('share-btn'),
  toast: document.getElementById('toast'),
};
let lastPointerType = 'mouse';
window.addEventListener('pointerdown', (e) => { lastPointerType = e.pointerType; }, true);

function hideOverlay() { ui.overlay.classList.add('hidden'); }

function showPanel(panel) {
  for (const p of document.querySelectorAll('#overlay .panel')) p.classList.toggle('hidden', p !== panel);
  ui.overlay.classList.remove('hidden');
}

function showTitle() {
  game.state = 'title';
  updateWalletUI();
  spinUIState();
  ui.titleBest.textContent = best;
  updateSteerUI();
  achDot();
  showPanel(ui.title);
}

function showGameOver() {
  game.state = 'over';
  game.overShownAt = performance.now();
  const isNewBest = game.score > best;
  if (isNewBest) { best = game.score; storage.set(BEST_KEY, best); }
  achBest('score', game.score);
  achSave();
  checkUnlocks();

  ui.overTitle.textContent = game.overTitle || 'Route over';
  ui.reason.textContent = game.overReason;
  ui.score.textContent = game.score;
  ui.best.textContent = best;
  ui.reached.textContent = `${DAY_NAMES[game.day].slice(0, 3)} W${game.week}`;   // furthest day / week
  ui.newBest.classList.toggle('hidden', !isNewBest || best === 0);
  ui.toast.textContent = '';
  adUI.overCoins.textContent = `+${game.runCoins} coins this run`;
  adUI.keep.classList.toggle('hidden', game.continued || game.overTitle !== 'Wipeout!');   // once per run
  adUI.keep.querySelector('small').textContent = Monetization.owns('remove_ads') ? 'once per run' : 'watch an ad · once per run';
  Monetization.noteGameOver();
  showPanel(ui.over);
}

// End of day: a perfect day earns one more subscriber house for tomorrow.
// Tapping continues to the next day; after Sunday comes the next week.
function showDaySummary() {
  game.state = 'summary';
  game.overShownAt = performance.now();
  pointers.clear();
  const s = game.stats;

  for (const t of game.street) t.newSub = false;
  const nextDay = (game.day + 1) % DAY_NAMES.length, nextWeek = nextDay === 0 ? game.week + 1 : game.week;
  if (s.perfect) {
    const free = daySlots(nextDay, nextWeek).filter((t) => !t.sub);
    if (free.length) { const t = pick(free); t.sub = true; t.newSub = true; s.added = 1; }
  }
  const subsNext = subsPlanned(nextDay, nextWeek);

  achAdd('days');
  achBest('reach', game.runDay + 1);
  achBest('score', game.score);
  achSave();
  checkUnlocks();
  const name = DAY_NAMES[game.day];
  ui.dayTitle.textContent = `${name[0]}${name.slice(1).toLowerCase()} done`;
  ui.dayPlace.textContent = theme().name;
  ui.dayPerfect.classList.toggle('hidden', !s.perfect);
  ui.dayPerfect.textContent = s.lucky ? 'LUCKY PERFECT DAY!' : 'PERFECT DELIVERY!';
  ui.sumDeliveries.textContent = `${s.deliveries}/${s.subs}`;
  ui.sumMailbox.textContent = s.mailbox;
  ui.sumWindows.textContent = s.windows;
  ui.sumBonus.textContent = s.bonusClean ? `${s.bonusPoints} CLEAR` : s.bonusPoints;
  ui.sumScore.textContent = game.score - s.startScore;
  adUI.sumCoins.textContent = `+${s.coins}`;
  adUI.double.classList.toggle('hidden', !s.coins || s.coinsDoubled);
  adUI.double.querySelector('small').textContent = Monetization.owns('remove_ads') ? 'no ad needed' : 'watch an ad';
  const parts = [];
  if (s.added) parts.push('Perfect day: +1 new subscriber');
  parts.push(`${subsNext} subscriber${subsNext === 1 ? '' : 's'} tomorrow`);
  ui.sumSubs.textContent = parts.join(' · ');
  const next = `${DAY_NAMES[nextDay][0]}${DAY_NAMES[nextDay].slice(1).toLowerCase()}`;
  ui.sumNext.textContent = nextDay === 0 ? `Tap for ${next} · Week ${game.week + 1}` : `Tap for ${next}`;
  showPanel(ui.day);
}

// Wipeout screen: replay the day you crashed on with the score you started
// it with (same week, same neighborhood, same subscribers).
function retryDay() {
  game.score = game.stats.startScore;
  game.totalDelivered = game.dayStartDelivered;
  game.lives = CONFIG.lives;
  setupDay();
  if (tilt.enabled) calibrateTilt();
  game.state = 'playing';
  hideOverlay();
  if (audio.settings.music !== 'off') startMusic();
  sfx.dayStart();
}
function overUnlocked() { return performance.now() - game.overShownAt > CONFIG.restartLock * 1000; }

function continueFromSummary() {
  const finished = game.day === DAY_NAMES.length - 1 ? game.week : 0;
  game.day++;
  game.runDay = (game.runDay || 0) + 1;
  if (game.day >= DAY_NAMES.length) { game.day = 0; game.week++; }   // keeps going forever
  setupDay();
  const go = () => {
    if (tilt.enabled) calibrateTilt();
    game.state = 'playing';
    hideOverlay();
    sfx.dayStart();
  };
  const scene = finished ? weekDone(finished) : null;   // medal + once-only cutscene at the end of a week
  if (scene) playCutscene(scene, go); else go();
}

function tryStartFromOverlay() {
  const unlocked = performance.now() - game.overShownAt > CONFIG.restartLock * 1000;
  if (game.state === 'paused') { resumeGame(); return; }
  if (game.state === 'title') { maybeFullscreen(); requestRun(); return; }
  if (game.state === 'summary' && unlocked) { continueFromSummary(); return; }
}

// Title screen: steering status + the iPhone "enable tilt" button.
function updateSteerUI() {
  if (!ui.tiltBtn) return;
  const secure = window.isSecureContext;
  ui.tiltBtn.classList.toggle('hidden', !(isTouchDevice && tilt.needsPermission && secure && !tilt.listening && !tilt.denied));
  ui.steerMode.textContent =
    tiltActive() ? 'Tilt steering on'
    : !isTouchDevice ? ''
    : tilt.needsPermission && !secure ? 'Tilt needs https: drag to steer'
    : tilt.denied ? 'Tilt not allowed: drag to steer'
    : tilt.listening ? 'Tilt or drag to steer' : 'Drag to steer';
}

ui.tiltBtn.addEventListener('click', async (e) => {
  e.stopPropagation();
  sfx.click();
  if (audio.settings.music !== 'off') startMusic();   // start audio while we still have the tap
  await requestTilt();   // shows the iPhone motion prompt
  if (game.state === 'title') requestRun();
});

ui.retryBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  if (game.state !== 'over' || !overUnlocked()) return;
  sfx.click();
  Monetization.maybeShowInterstitial(() => { if (game.state === 'over') retryDay(); });
});
ui.newRunBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  if (game.state !== 'over' || !overUnlocked()) return;
  sfx.click();
  Monetization.maybeShowInterstitial(() => { if (game.state === 'over') startGame(); });
});

// Tilt sensitivity slider (start screen + pause menu), saved.
function updateTiltUI() {
  document.querySelectorAll('.set-tilt').forEach((r) => { r.value = tilt.sens; });
  document.querySelectorAll('.tilt-val').forEach((b) => { b.textContent = tilt.sens; });
}
document.querySelectorAll('.set-tilt').forEach((r) => {
  r.addEventListener('click', (e) => e.stopPropagation());
  r.addEventListener('input', () => {
    tilt.sens = clamp(parseInt(r.value, 10) || CONFIG.tiltSensDefault, 1, 10);
    storage.set(TILT_KEY, tilt.sens);
    updateTiltUI();
  });
});
updateTiltUI();

ui.overlay.addEventListener('click', (e) => {
  if (e.target.closest('#share-btn') || e.target.closest('#tilt-btn') || e.target.closest('.audio-row') || e.target.closest('.tilt-row') || e.target.closest('#resume-btn') || e.target.closest('.over-btns') || e.target.closest('.title-btns') || e.target.closest('.menu-panel') || e.target.closest('.ad-btn') || e.target.closest('.restore-btn') || e.target.closest('.policy-link')) return;
  if (game.state === 'paused') return;   // only the Resume button unpauses
  tryStartFromOverlay();
});

ui.share.addEventListener('click', async (e) => {
  e.stopPropagation();
  sfx.click();
  const n = game.totalDelivered, day = DAY_NAMES[game.day];
  const text = `I delivered ${n} paper${n === 1 ? '' : 's'} and reached ${day[0]}${day.slice(1).toLowerCase()} of week ${game.week} in Route Rush. Beat that.`;
  const url = location.href.startsWith('http') ? location.href : '';
  if (navigator.share) {
    try { await navigator.share({ title: 'Route Rush', text, url: url || undefined }); return; }
    catch (err) { if (err && err.name === 'AbortError') return; }
  }
  const ok = await copyText(url ? `${text} ${url}` : text);
  ui.toast.textContent = ok ? 'Copied to clipboard!' : text;
});

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch (e) { /* fall through */ }
  try {   // Fallback for plain-http LAN testing, where the Clipboard API is blocked
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (e) { return false; }
}


function maybeFullscreen() {
  if (!CONFIG.fullscreenOnTouch || lastPointerType !== 'touch') return;
  // The apps are already full screen. On iOS the web Fullscreen API puts up
  // Safari's full-screen-website mode (an X button and "typing" warnings).
  const cap = window.Capacitor;
  if (cap && cap.isNativePlatform && cap.isNativePlatform()) return;
  const el = document.documentElement;
  if (document.fullscreenElement || !el.requestFullscreen) return;
  el.requestFullscreen({ navigationUI: 'hide' })
    .then(() => screen.orientation && screen.orientation.lock && screen.orientation.lock('portrait'))
    .catch(() => { /* not allowed (e.g. iOS Safari): ignore */ });
}


// ---------------------------------------------------------------------
// 9b. SOUND
// Every effect is synthesized with the Web Audio API (no sound files): one
// function per sound, sfx.throw(), sfx.mailbox() ... Music is either your
// song (CONFIG.musicFile) or a generated chiptune that changes key and tempo
// per neighborhood (THEMES[].music). One AudioContext, unlocked by the first
// tap. Routing: sounds -> sfx bus / music bus -> master volume -> speakers.
// ---------------------------------------------------------------------
const AUDIO_KEY = 'routeRush.audio';
const audio = {
  ctx: null, master: null, sfxBus: null, musicBus: null, noise: null, voices: {},
  settings: { volume: CONFIG.masterVolume, sfx: true, music: CONFIG.defaultMusic },   // saved
};
try { Object.assign(audio.settings, JSON.parse(storage.get(AUDIO_KEY, '{}'))); } catch (e) { /* bad save: defaults */ }
function saveAudio() { storage.set(AUDIO_KEY, JSON.stringify(audio.settings)); }

function unlockAudio() {
  if (!audio.ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* older Safari */ }
    const ctx = audio.ctx = new AC();
    audio.master = ctx.createGain();
    audio.master.connect(ctx.destination);
    audio.sfxBus = ctx.createGain();
    audio.sfxBus.connect(audio.master);
    audio.musicBus = ctx.createGain();
    audio.musicBus.connect(audio.master);
    const buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    audio.noise = buf;
    applyAudioSettings();
  }
  if (audio.ctx.state !== 'running') audio.ctx.resume().catch(() => { /* needs a tap */ });
}
// iPhone only starts audio inside a tap, so try on every kind of first input.
for (const ev of ['pointerdown', 'touchend', 'click', 'keydown']) window.addEventListener(ev, unlockAudio, true);

function applyAudioSettings() {
  const s = audio.settings;
  if (audio.ctx) {
    const t = audio.ctx.currentTime;
    audio.master.gain.setTargetAtTime(s.volume, t, 0.02);
    audio.sfxBus.gain.setTargetAtTime(s.sfx ? CONFIG.sfxVolume : 0, t, 0.02);
    audio.musicBus.gain.setTargetAtTime(CONFIG.musicVolume, t, 0.02);
  }
  updateAudioUI();
}

// --- Synth helpers ---
const NOTE = (m) => 440 * Math.pow(2, (m - 69) / 12);   // MIDI note -> Hz
function sfxOn() { return !!audio.ctx && audio.settings.sfx; }   // a just-unlocked context may still be resuming: sounds queue up
function jit(f) { return f * (1 + (Math.random() * 2 - 1) * CONFIG.pitchJitter); }
// At most `max` copies of one sound at a time.
function claim(name, max, dur) {
  const n = audio.voices[name] || 0;
  if (n >= max) return false;
  audio.voices[name] = n + 1;
  setTimeout(() => { audio.voices[name]--; }, dur * 1000 + 40);
  return true;
}
// One enveloped oscillator note. o: { f, f2 (glide to), type, dur, vol, at (delay) | t0 (absolute), bus }
// Sound-effect voice cap (music isn't counted).
function voice(o, d) {
  if (o.bus && o.bus !== audio.sfxBus) return true;
  if ((audio.sfxLive || 0) >= CONFIG.maxVoices) return false;
  audio.sfxLive = (audio.sfxLive || 0) + 1;
  setTimeout(() => { audio.sfxLive--; }, ((o.at || 0) + d) * 1000 + 50);
  return true;
}
function tone(o) {
  const ctx = audio.ctx, t = o.t0 != null ? o.t0 : ctx.currentTime + (o.at || 0), d = o.dur;
  if (!voice(o, d)) return;
  const osc = ctx.createOscillator(), g = ctx.createGain();
  osc.type = o.type || 'square';
  osc.frequency.setValueAtTime(o.f, t);
  if (o.f2) osc.frequency.exponentialRampToValueAtTime(o.f2, t + d);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(o.vol, t + (o.attack || 0.005));
  g.gain.exponentialRampToValueAtTime(0.0001, t + d);
  osc.connect(g);
  g.connect(o.bus || audio.sfxBus);
  osc.start(t);
  osc.stop(t + d + 0.02);
}
// Filtered noise burst. o: { f, f2, filter, q, dur, vol, at | t0, bus }
function noise(o) {
  const ctx = audio.ctx, t = o.t0 != null ? o.t0 : ctx.currentTime + (o.at || 0), d = o.dur;
  if (!voice(o, d)) return;
  const src = ctx.createBufferSource(), flt = ctx.createBiquadFilter(), g = ctx.createGain();
  src.buffer = audio.noise;
  src.loop = true;
  flt.type = o.filter || 'bandpass';
  flt.Q.value = o.q || 1;
  flt.frequency.setValueAtTime(o.f, t);
  if (o.f2) flt.frequency.exponentialRampToValueAtTime(o.f2, t + d);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(o.vol, t + (o.attack || 0.004));
  g.gain.exponentialRampToValueAtTime(0.0001, t + d);
  src.connect(flt); flt.connect(g); g.connect(o.bus || audio.sfxBus);
  src.start(t, Math.random() * 0.5);
  src.stop(t + d + 0.02);
}
function notes(list, step, type, vol, at = 0) {   // quick melody: [midi, lengthInSteps?]
  let t = at;
  for (const n of list) {
    const [m, len] = Array.isArray(n) ? n : [n, 1];
    if (m) tone({ type, f: NOTE(m), dur: step * len * 0.95, vol, at: t });
    t += step * len;
  }
}

// --- Sound effects ---
const sfx = {
  throw() {
    if (!sfxOn() || !claim('throw', 3, 0.15)) return;
    noise({ filter: 'bandpass', f: jit(800), f2: jit(3800), q: 0.9, dur: 0.13, vol: 0.32 });
  },
  // Success blip that climbs a semitone per consecutive delivery.
  blip(step, vol = 0.16) {
    if (!sfxOn() || !claim('blip', 3, 0.16)) return;
    const f = NOTE(76 + Math.min(step, CONFIG.comboMaxSteps));
    tone({ type: 'square', f, dur: 0.07, vol });
    tone({ type: 'square', f: f * 1.5, dur: 0.09, vol: vol * 0.8, at: 0.06 });
  },
  property(step) {   // soft thud on the lawn
    if (!sfxOn() || !claim('thud', 3, 0.15)) return;
    tone({ type: 'sine', f: jit(150), f2: 55, dur: 0.14, vol: 0.45 });
    noise({ filter: 'lowpass', f: 500, dur: 0.06, vol: 0.2 });
    this.blip(step, 0.07);
  },
  porch(step) {      // solid thump + blip
    if (!sfxOn() || !claim('thump', 3, 0.15)) return;
    tone({ type: 'sine', f: jit(130), f2: 45, dur: 0.13, vol: 0.6 });
    tone({ type: 'triangle', f: jit(95), f2: 60, dur: 0.1, vol: 0.3 });
    noise({ filter: 'lowpass', f: 380, dur: 0.07, vol: 0.3 });
    this.blip(step);
  },
  mailbox(step) {    // metallic clang + bright rising ding: the best sound in the game
    if (!sfxOn() || !claim('mailbox', 2, 0.6)) return;
    const c = jit(1180);
    tone({ type: 'square', f: c, dur: 0.28, vol: 0.12 });
    tone({ type: 'square', f: c * 1.47, dur: 0.22, vol: 0.08 });
    tone({ type: 'triangle', f: c * 2.03, dur: 0.18, vol: 0.1 });
    noise({ filter: 'highpass', f: 4000, dur: 0.05, vol: 0.2 });
    const s = Math.min(step, CONFIG.comboMaxSteps);
    notes([84 + s, 88 + s, 91 + s, [96 + s, 3]], 0.055, 'square', 0.13, 0.07);
    tone({ type: 'sine', f: NOTE(96 + s), dur: 0.5, vol: 0.12, at: 0.24 });
  },
  glass() {
    if (!sfxOn() || !claim('glass', 2, 0.45)) return;
    noise({ filter: 'highpass', f: 2600, dur: 0.42, vol: 0.38 });
    for (let i = 0; i < 6; i++) tone({ type: i % 2 ? 'square' : 'sine', f: 2400 + Math.random() * 3600, dur: 0.05 + Math.random() * 0.08, vol: 0.07, at: i * 0.028 });
  },
  clatter() {        // trash cans, fences, lawn ornaments
    if (!sfxOn() || !claim('clatter', 2, 0.25)) return;
    for (const at of [0, 0.06, 0.13]) noise({ filter: 'bandpass', f: jit(1300), q: 2, dur: 0.07, vol: 0.28, at });
    tone({ type: 'square', f: jit(190), f2: 110, dur: 0.14, vol: 0.1 });
  },
  missed() {         // soft "bwomp", not punishing
    if (!sfxOn() || !claim('missed', 1, 0.3)) return;
    tone({ type: 'sine', f: 240, f2: 110, dur: 0.3, vol: 0.14 });
  },
  bark() {
    if (!sfxOn() || !claim('bark', 1, 0.3)) return;
    for (const at of [0, 0.15]) {
      tone({ type: 'square', f: jit(540), f2: 260, dur: 0.08, vol: 0.13, at });
      noise({ filter: 'bandpass', f: 900, q: 3, dur: 0.08, vol: 0.22, at });
    }
  },
  honk() {
    if (!sfxOn() || !claim('honk', 1, 0.35)) return;
    tone({ type: 'square', f: 392, dur: 0.3, vol: 0.1 });
    tone({ type: 'square', f: 494, dur: 0.3, vol: 0.08 });
  },
  streetcarBell() {  // "clang clang"
    if (!sfxOn() || !claim('bell', 1, 0.7)) return;
    for (const at of [0, 0.3]) {
      tone({ type: 'triangle', f: 1046, dur: 0.45, vol: 0.2, at });
      tone({ type: 'sine', f: 2620, dur: 0.3, vol: 0.09, at });
      tone({ type: 'square', f: 1568, dur: 0.06, vol: 0.06, at });
    }
  },
  crash(gameOver) {  // skid + crunch (+ descending jingle when the run is over)
    if (!sfxOn() || !claim('crash', 1, 1.6)) return;
    noise({ filter: 'bandpass', f: 2600, f2: 1600, q: 6, dur: 0.24, vol: 0.25 });
    noise({ filter: 'lowpass', f: 1100, f2: 140, dur: 0.45, vol: 0.7, at: 0.12 });
    tone({ type: 'square', f: 95, f2: 38, dur: 0.35, vol: 0.22, at: 0.12 });
    if (gameOver) notes([72, 67, 64, [60, 3]], 0.15, 'square', 0.12, 0.75);
  },
  dayStart() {       // bike bell "ding ding" + short upbeat jingle
    if (!sfxOn() || !claim('day', 1, 1.2)) return;
    for (const at of [0, 0.17]) { tone({ type: 'triangle', f: 2093, dur: 0.22, vol: 0.16, at }); tone({ type: 'sine', f: 3136, dur: 0.15, vol: 0.06, at }); }
    notes([60, 64, 67, [72, 2], 0, [76, 2]], 0.09, 'square', 0.1, 0.45);
  },
  faster() {         // rising whoosh
    if (!sfxOn() || !claim('faster', 1, 0.4)) return;
    noise({ filter: 'bandpass', f: 400, f2: 3500, q: 1.2, dur: 0.35, vol: 0.22 });
    tone({ type: 'square', f: 300, f2: 900, dur: 0.3, vol: 0.06 });
  },
  perfect() {        // fanfare
    if (!sfxOn() || !claim('fanfare', 1, 1.4)) return;
    notes([67, 72, 76, [79, 2], 76, [84, 4]], 0.11, 'square', 0.12);
    notes([[55, 2], [60, 2], [64, 2], [60, 4]], 0.11, 'triangle', 0.18);
  },
  clear() {          // bonus course finished clean
    if (!sfxOn() || !claim('fanfare', 1, 0.8)) return;
    notes([72, 76, 79, [84, 3]], 0.09, 'square', 0.12);
  },
  boing() {          // ramp launch
    if (!sfxOn() || !claim('boing', 1, 0.3)) return;
    tone({ type: 'sine', f: 180, f2: 720, dur: 0.28, vol: 0.32 });
    tone({ type: 'square', f: 90, f2: 360, dur: 0.24, vol: 0.06 });
    noise({ filter: 'bandpass', f: 600, f2: 2500, dur: 0.2, vol: 0.15 });
  },
  land() {
    if (!sfxOn() || !claim('land', 1, 0.2)) return;
    tone({ type: 'sine', f: 110, f2: 45, dur: 0.15, vol: 0.5 });
    noise({ filter: 'lowpass', f: 420, dur: 0.09, vol: 0.25 });
  },
  ping() {           // bonus target
    if (!sfxOn() || !claim('ping', 2, 0.3)) return;
    const f = jit(NOTE(88));
    tone({ type: 'sine', f, dur: 0.25, vol: 0.25 });
    tone({ type: 'sine', f: f * 1.5, dur: 0.2, vol: 0.12, at: 0.03 });
  },
  pedalTick(speed) { // one soft tick per pedal stroke
    if (!sfxOn() || !claim('tick', 2, 0.05)) return;
    noise({ filter: 'bandpass', f: 1500 + speed * 4, q: 5, dur: 0.03, vol: 0.12 * CONFIG.pedalVolume });
  },
  type() {           // typewriter tick in cutscenes
    if (!sfxOn() || !claim('type', 2, 0.05)) return;
    tone({ type: 'square', f: jit(880), dur: 0.018, vol: 0.025 });
  },
  power(type) {        // a different pickup sound for each power-up
    if (!sfxOn() || !claim('power', 1, 0.3)) return;
    if (type === 'shield') { notes([60, 64, 67, [72, 3]], 0.06, 'triangle', 0.22); tone({ type: 'sine', f: 1200, f2: 1800, dur: 0.25, vol: 0.06 }); }
    else if (type === 'magnet') { tone({ type: 'square', f: 220, f2: 880, dur: 0.22, vol: 0.08 }); tone({ type: 'square', f: 230, f2: 900, dur: 0.22, vol: 0.05, at: 0.05 }); }
    else if (type === 'double') notes([[84, 1], 0, [84, 1], [91, 3]], 0.06, 'square', 0.1);
    else if (type === 'slowmo') { tone({ type: 'sine', f: 900, f2: 220, dur: 0.5, vol: 0.18 }); tone({ type: 'triangle', f: 450, f2: 110, dur: 0.5, vol: 0.1 }); }
    else { noise({ filter: 'bandpass', f: 600, f2: 4000, q: 1, dur: 0.3, vol: 0.25 }); notes([72, 76, 72, 79], 0.05, 'square', 0.07, 0.1); }
  },
  click() {
    if (!sfxOn()) return;
    tone({ type: 'square', f: 1800, dur: 0.025, vol: 0.08 });
  },
};

// Pedal whir: one quiet looping tone that follows the bike's speed.
const pedal = { osc: null, flt: null, gain: null };
function updatePedalSound(on) {
  if (!audio.ctx) return;
  if (!pedal.osc) {
    pedal.osc = audio.ctx.createOscillator();
    pedal.flt = audio.ctx.createBiquadFilter();
    pedal.gain = audio.ctx.createGain();
    pedal.osc.type = 'triangle';
    pedal.flt.type = 'lowpass';
    pedal.gain.gain.value = 0;
    pedal.osc.connect(pedal.flt); pedal.flt.connect(pedal.gain); pedal.gain.connect(audio.sfxBus);
    pedal.osc.start();
  }
  const t = audio.ctx.currentTime, speed = game.speed || 0;
  pedal.gain.gain.setTargetAtTime(on ? 0.05 * CONFIG.pedalVolume : 0, t, 0.08);
  pedal.osc.frequency.setTargetAtTime(50 + speed * 0.12, t, 0.2);
  pedal.flt.frequency.setTargetAtTime(250 + speed * 1.4, t, 0.2);
}

// --- Music ---
// 'song' plays CONFIG.musicFile through the music bus (so volume and ducking
// work on iPhone too); 'chip' plays the generated chiptune; 'off' is silence.
const music = { el: null, chip: null, on: false };
function startMusic() {
  unlockAudio();
  if (!audio.ctx) return;
  music.on = true;
  const mode = audio.settings.music;
  if (mode !== 'song' && music.el) music.el.pause();
  if (mode !== 'chip') stopChip();
  if (mode === 'song') {
    if (!music.el) {
      music.el = new Audio(CONFIG.musicFile);
      music.el.loop = true;
      music.el.preload = 'auto';
      audio.ctx.createMediaElementSource(music.el).connect(audio.musicBus);
    }
    if (!document.hidden && game.state !== 'paused') music.el.play().catch(() => { /* retried on the next tap */ });
  } else if (mode === 'chip' && !music.chip && game.state !== 'paused') {
    music.chip = { step: 0, next: audio.ctx.currentTime + 0.1, timer: setInterval(scheduleChip, 25) };
  }
}
function pauseMusic() { if (music.el) music.el.pause(); stopChip(); }
function stopChip() { if (music.chip) { clearInterval(music.chip.timer); music.chip = null; } }
// Briefly drop the music under a crash.
function duckMusic() {
  if (!audio.ctx) return;
  const g = audio.musicBus.gain, t = audio.ctx.currentTime;
  g.cancelScheduledValues(t);
  g.setTargetAtTime(CONFIG.musicVolume * CONFIG.musicDuck, t, 0.03);
  g.setTargetAtTime(CONFIG.musicVolume, t + 0.8, 0.4);
}

// Chiptune: 4-bar loop of bass, arpeggio, a seeded little melody and drums,
// in the neighborhood's key, scale, tempo and swing. Notes are scheduled a
// moment ahead so timing stays tight even if a frame stutters.
const SCALES = {
  major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10], mixo: [0, 2, 4, 5, 7, 9, 10], dorian: [0, 2, 3, 5, 7, 9, 10],
};
function scheduleChip() {
  const st = music.chip, ctx = audio.ctx;
  if (!st || ctx.state !== 'running') return;
  const m = theme().music, fast = game.phase !== 'route' && game.state === 'playing' ? 1.08 : 1;   // bonus course: a bit quicker
  const step = 60 / (m.bpm * fast) / 4;
  while (st.next < ctx.currentTime + 0.12) {
    chipStep(st.step, st.next, m, step);
    st.next += step * (st.step % 2 === 0 ? 1 + m.swing : 1 - m.swing);
    st.step = (st.step + 1) % 64;
  }
}
function chipStep(i, t0, m, step) {
  const bus = audio.musicBus, sc = SCALES[m.scale], s = i % 16, deg = m.prog[i >> 4];
  const chord = (k) => { const idx = deg + k * 2; return m.root + sc[idx % 7] + 12 * Math.floor(idx / 7); };
  if (s % 4 === 0) tone({ t0, bus, type: 'triangle', f: NOTE(chord(0) - 24), dur: step * 3.5, vol: 0.32 });
  if (s % 4 === 2) tone({ t0, bus, type: 'triangle', f: NOTE(chord(s % 8 === 2 ? 2 : 0) - 12), dur: step * 1.5, vol: 0.18 });
  if (s % 2 === 0) tone({ t0, bus, type: 'square', f: NOTE(chord([0, 1, 2, 1][(s / 2) % 4]) + 12), dur: step * 1.4, vol: 0.035 });
  if (s % 4 === 0 && hash(m.seed, (i % 32) + 1) > 0.3) {   // melody repeats every 2 bars
    const k = (hash(m.seed, i % 32) * 4) | 0;
    tone({ t0, bus, type: 'square', f: NOTE(chord(k === 3 ? 1 : k) + 24), dur: step * (hash(m.seed, i % 32 + 99) > 0.5 ? 3.5 : 1.8), vol: 0.05 });
  }
  if (s % 8 === 0) tone({ t0, bus, type: 'sine', f: 150, f2: 45, dur: 0.12, vol: 0.4 });            // kick
  if (s % 8 === 4) noise({ t0, bus, filter: 'bandpass', f: 1800, q: 0.8, dur: 0.09, vol: 0.16 });    // snare
  if (s % 2 === 1) noise({ t0, bus, filter: 'highpass', f: 7000, dur: 0.025, vol: 0.06 });           // hat
}

// --- Pause ---
function pauseGame() {
  if (game.state !== 'playing') return;
  game.state = 'paused';
  pointers.clear();
  input.left = input.right = false;
  game.queuedThrow = 0;   // nothing tapped before pausing fires afterwards
  tilt.cal = null;
  document.getElementById('pause-recenter').classList.toggle('hidden', !tilt.enabled);
  showPauseView('main');
  pauseMusic();
  updatePedalSound(false);
  showPanel(ui.pause);
}
function resumeGame() {
  if (game.state !== 'paused') return;
  game.state = 'playing';
  pointers.clear();
  calibrateTilt();   // re-find "level": the phone was probably put down or held differently
  hideOverlay();
  if (music.on) startMusic();
}
// Auto-pause: phone locked, app in the background, tab switched, window left.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { pauseGame(); pauseMusic(); }
  else {
    if (music.on && game.state !== 'paused') startMusic();
    if (game.state === 'playing') calibrateTilt();   // back from the background
  }
});
window.addEventListener('pagehide', () => { pauseGame(); pauseMusic(); });
window.addEventListener('blur', () => pauseGame());

// Pause menu: RESUME / RETRY DAY / SETTINGS / MAIN MENU (with a confirm).
const pauseUI = {
  main: document.getElementById('pause-main'),
  confirm: document.getElementById('pause-confirm'),
  settings: document.getElementById('pause-settings-box'),
  settingsBtn: document.getElementById('pause-settings'),
};
function showPauseView(v) {
  pauseUI.main.classList.toggle('hidden', v !== 'main');
  pauseUI.confirm.classList.toggle('hidden', v !== 'confirm');
  if (v === 'main') { pauseUI.settings.classList.add('hidden'); pauseUI.settingsBtn.classList.remove('open'); }
}
function quitToMenu() {
  if (game.state !== 'paused') return;
  if (game.score > best) { best = game.score; storage.set(BEST_KEY, best); }   // saved like a normal game over
  checkUnlocks();
  pauseMusic();
  music.on = false;
  updatePedalSound(false);
  resetGame();
  showTitle();
}
const onTap = (id, fn) => document.getElementById(id).addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); fn(); });
onTap('pause-recenter', () => {   // resume with "hold steady"; this hold becomes "straight"
  if (game.state !== 'paused') return;
  resumeGame();
  if (tilt.cal) tilt.cal.manual = true;
});
onTap('pause-retry', () => { if (game.state === 'paused') { if (game.tutorial) startTutorial(); else retryDay(); } });
onTap('pause-settings', () => {
  const open = pauseUI.settings.classList.toggle('hidden') === false;
  pauseUI.settingsBtn.classList.toggle('open', open);
});
onTap('pause-quit', () => showPauseView('confirm'));
onTap('quit-yes', quitToMenu);
onTap('quit-no', () => showPauseView('main'));

// --- Sound settings UI (start screen + pause menu) ---
const MUSIC_MODES = ['song', 'chip', 'off'];
const MUSIC_LABEL = { song: '🎵 SONG', chip: '🎵 8-BIT', off: '🔇 MUSIC' };
function updateAudioUI() {
  const s = audio.settings;
  document.querySelectorAll('.set-sfx').forEach((b) => { b.textContent = s.sfx ? '🔊 SFX' : '🔇 SFX'; b.classList.toggle('off', !s.sfx); });
  document.querySelectorAll('.set-music').forEach((b) => { b.textContent = MUSIC_LABEL[s.music]; b.classList.toggle('off', s.music === 'off'); });
  document.querySelectorAll('.set-vol').forEach((r) => { r.value = Math.round(s.volume * 100); });
}
function cycleMusic() {
  const s = audio.settings;
  s.music = MUSIC_MODES[(MUSIC_MODES.indexOf(s.music) + 1) % MUSIC_MODES.length];
  saveAudio();
  if (s.music === 'off') { pauseMusic(); music.on = false; } else startMusic();
  updateAudioUI();
}
document.querySelectorAll('.set-sfx').forEach((b) => b.addEventListener('click', (e) => {
  e.stopPropagation(); unlockAudio();
  audio.settings.sfx = !audio.settings.sfx; saveAudio(); applyAudioSettings(); sfx.click();
}));
document.querySelectorAll('.set-music').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); cycleMusic(); }));
document.querySelectorAll('.set-vol').forEach((r) => {
  r.addEventListener('click', (e) => e.stopPropagation());
  r.addEventListener('input', () => { unlockAudio(); audio.settings.volume = r.value / 100; saveAudio(); applyAudioSettings(); });
});
ui.pauseBtn.addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); pauseGame(); });
ui.resumeBtn.addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); resumeGame(); });
updateAudioUI();


// ---------------------------------------------------------------------
// 9d. COINS, SHOP, DAILY SPIN
// Coins are earned on the route and spent on cosmetics only (outfits, bike
// colors, paper styles, trails). Riders with skills are never sold. Every ad
// and real-money purchase goes through monetization.js (Monetization.*).
// ---------------------------------------------------------------------
const COINS_KEY = 'routeRush.coins';
const SHOP_KEY = 'routeRush.shop';
const SPIN_KEY = 'routeRush.dailySpin';

let wallet = Math.max(0, parseInt(storage.get(COINS_KEY, '0'), 10) || 0);
function saveWallet() { storage.set(COINS_KEY, wallet); }
// Coins earned during a run (route events).
function addCoins(n) {
  if (!n) return;
  wallet += n;
  game.runCoins = (game.runCoins || 0) + n;
  if (game.stats) game.stats.coins = (game.stats.coins || 0) + n;
  achAdd('coins', n);
  game.coinBump = 0.25;
  saveWallet();
}
function giveCoins(n) { wallet += n; saveWallet(); updateWalletUI(); }   // shop / spin / purchases

// --- Catalog (prices live in CONFIG.shopPrices) ---
const OUTFIT_SETS = [
  { name: 'NIGHT SHIFT', shirt: '#2b2b35', pants: '#1a1c2c', helmet: '#ffd23f' },
  { name: 'FOUNTAIN TEAL', shirt: '#2a8a8a', pants: '#f2e6c8', helmet: '#f7f4ea' },
  { name: 'BBQ RED', shirt: '#b8322f', pants: '#2b2b35', helmet: '#f2e6c8' },
  { name: 'JAZZ PURPLE', shirt: '#6f3fb0', pants: '#1a1c2c', helmet: '#ffd23f' },
  { name: 'FALL LEAVES', shirt: '#e07a2e', pants: '#5a3a24', helmet: '#3f8a3a' },
];
const OUTFIT_RARE = { name: 'SUNBURST', shirt: '#ffd23f', pants: '#3a2a6b', helmet: '#ff8c42', rare: true };
function outfitsFor(r) {
  const i = RIDERS.indexOf(r);
  const sets = [OUTFIT_SETS[i % 5], OUTFIT_SETS[(i + 2) % 5], OUTFIT_RARE];
  return [
    { id: `outfit:${r.id}:0`, name: 'ORIGINAL', shirt: r.shirt, pants: r.pants, helmet: r.helmet, free: true },
    ...sets.map((o, k) => ({ ...o, id: `outfit:${r.id}:${k + 1}`, tier: o.rare ? 'outfitRare' : k ? 'outfit2' : 'outfit1' })),
  ];
}
const BIKES = [
  { id: 'bike:stock', name: 'STOCK', frame: '#a7b0ba', bar: '#a7b0ba', tire: '#2b2b35', free: true },
  { id: 'bike:red', name: 'CLASSIC RED', frame: '#d64545', bar: '#e8e8e8', tire: '#2b2b35' },
  { id: 'bike:kcblue', name: 'KC BLUE', frame: '#3a7bd5', bar: '#e8e8e8', tire: '#2b2b35' },
  { id: 'bike:neon', name: 'NEON GREEN', frame: '#7dff4f', bar: '#1a1c2c', tire: '#16201a' },
  { id: 'bike:mint', name: 'MINT', frame: '#7fd0c4', bar: '#f7f4ea', tire: '#f7f4ea' },
  { id: 'bike:pink', name: 'HOT PINK', frame: '#f15bb5', bar: '#f7f4ea', tire: '#2b2b35' },
  { id: 'bike:bmx', name: 'MIDNIGHT', frame: '#1a1c2c', bar: '#ff8c42', tire: '#0e0f16' },
  { id: 'bike:chrome', name: 'CHROME', frame: '#e8edf2', bar: '#ffffff', tire: '#4a4f5a', rare: true },
  { id: 'bike:gold', name: 'SOLID GOLD', frame: '#ffd23f', bar: '#fff2a8', tire: '#7a5a12', rare: true },
  // LEGENDARY: the frame color runs through `paint` (animated on the road), with a
  // colored glow (`aura`, r,g,b) and sparkles in the `spark` colors around the bike.
  { id: 'bike:flames', name: 'HOT FLAMES', frame: '#ff5a1f', paint: ['#ff2a1f', '#ff7a1f', '#ffd23f', '#ff7a1f'], bar: '#1a1c2c', tire: '#2b1410', aura: '255,110,40', spark: ['#ffd23f', '#ff7a1f', '#ff2a1f'], legend: true },
  { id: 'bike:galaxy', name: 'GALAXY', frame: '#5b2a9e', paint: ['#2a1a5e', '#5b2a9e', '#2a1a5e', '#f7f4ea', '#7a3fd0', '#2a1a5e'], bar: '#c9a6ff', tire: '#120c24', aura: '150,90,255', spark: ['#ffffff', '#c9a6ff', '#8fbfff'], legend: true },
  { id: 'bike:lightning', name: 'LIGHTNING', frame: '#3a9bff', paint: ['#1a4fd0', '#3a9bff', '#ffffff', '#3a9bff', '#1a4fd0'], bar: '#ffffff', tire: '#101830', aura: '90,170,255', spark: ['#ffffff', '#8fe0ff', '#ffe95a'], legend: true },
  { id: 'bike:diamond', name: 'DIAMOND', frame: '#bff4ff', paint: ['#e8fbff', '#9fe7f5', '#ffffff', '#7fd0e8', '#d4f6ff'], bar: '#ffffff', tire: '#5a7a8a', aura: '170,240,255', spark: ['#ffffff', '#bff4ff', '#ffe9fb'], legend: true },
  { id: 'bike:rainbow', name: 'RAINBOW ROYALE', frame: '#ff5a5f', paint: ['#ff5a5f', '#ff9f43', '#ffd23f', '#7dff4f', '#2ec4b6', '#3a7bd5', '#9b5de5', '#f15bb5'], bar: '#ffffff', tire: '#1a1c2c', aura: '255,255,255', spark: ['#ff5a5f', '#ffd23f', '#7dff4f', '#2ec4b6', '#9b5de5', '#f15bb5'], legend: true },
  // ULTIMATE: switches between every LEGENDARY look (`cycle`) every CONFIG.paintCycleTime seconds.
  { id: 'bike:chameleon', name: 'CHAMELEON', frame: '#ff2a1f', paint: ['#ff2a1f', '#5b2a9e', '#3a9bff', '#bff4ff', '#7dff4f', '#f15bb5'], cycle: ['bike:flames', 'bike:galaxy', 'bike:lightning', 'bike:diamond', 'bike:rainbow'], bar: '#ffffff', tire: '#1a1c2c', legend: true, ultimate: true },
];
// Frame color of a paint job at art pixel (x, y); `step` moves a LEGENDARY paint along.
function paintIndex(b, x, y, step = 0) { const n = b.paint.length; return ((x + y + step) % n + n) % n; }
function paintAt(b, x, y, step = 0) { return b.paint ? b.paint[paintIndex(b, x, y, step)] : b.frame; }
const PAPERS = [
  { id: 'paper:classic', name: 'CLASSIC', free: true },
  { id: 'paper:comic', name: 'ROLLED COMIC' },
  { id: 'paper:pizza', name: 'PIZZA BOX' },
  { id: 'paper:glow', name: 'GLOWING', rare: true },
  { id: 'paper:gold', name: 'GOLD PAPER', rare: true },
];
const TRAILS = [
  { id: 'trail:none', name: 'NONE', free: true },
  { id: 'trail:smoke', name: 'SMOKE PUFF', colors: ['#d8d8d8', '#b8b8b8'] },
  { id: 'trail:leaves', name: 'LEAVES', colors: ['#e07a2e', '#c9452f', '#e8b33a', '#4a9a3e'] },
  { id: 'trail:confetti', name: 'CONFETTI', colors: ['#ffd23f', '#ff5a5f', '#2ec4b6', '#3a7bd5', '#f15bb5'] },
  { id: 'trail:sparkles', name: 'SPARKLES', colors: ['#fff7d6', '#ffd23f', '#ffffff'], rare: true },
];
const SHOP_TABS = { outfits: 'OUTFITS', bikes: 'BIKES', papers: 'PAPERS', trails: 'TRAILS', coins: 'COINS' };
function itemPrice(it) { return it.free ? 0 : CONFIG.shopPrices[it.tier || it.id] || 0; }

// Paper styles (7 px wide like the classic one).
SPR.paper_classic = SPR.paper;
SPR.paper_comic = spriteFromArt(['.kkkkk.', 'kcmycmk', '.kkkkk.'], { k: PAL.k, c: '#2ec4b6', m: '#f15bb5', y: '#ffd23f' });
SPR.paper_pizza = spriteFromArt(['kkkkkkk', 'kbbbbbk', 'kbBrBbk', 'kbbbbbk', 'kkkkkkk'], { k: '#5a3a24', b: '#c9894f', B: '#e0ac7e', r: '#d64545' });
SPR.paper_glow = spriteFromArt(['.kkkkk.', 'kwwywwk', '.kkkkk.'], { k: '#c9921e', w: '#fffbe6', y: '#ffd23f' });
SPR.paper_gold = spriteFromArt(['.kkkkk.', 'kaaYaak', '.kkkkk.'], { k: '#7a5a12', a: '#ffd23f', Y: '#fff2a8' });
SPR.paperHalo = spriteFromFn(13, 9, (px) => {
  for (let y = 0; y < 9; y++) for (let x = 0; x < 13; x++) {
    const d = ((x + 0.5 - 6.5) / 6.5) ** 2 + ((y + 0.5 - 4.5) / 4.5) ** 2;
    if (d <= 1) px(x, y, d < 0.45 ? 'rgba(255,240,150,0.55)' : 'rgba(255,230,120,0.28)');
  }
});
SPR.noAds = spriteFromArt([   // "AD" crossed out
  '..rrrrr..',
  '.r.....r.',
  'r.ww.wwrr',
  'rw.wrw.wr',
  'rwwwrw.wr',
  'rw.rrw.wr',
  'rrw.ww..r',
  '.r.....r.',
  '..rrrrr..',
], { r: '#ff5a5f', w: '#f7f4ea' });
SPR.coin = spriteFromArt(['.kkk.', 'kaYak', 'kaYak', 'kaYak', '.kkk.'], { k: '#7a5a12', a: '#ffd23f', Y: '#fff2a8' });

// --- Owned + equipped ---
const shop = (() => {
  const base = { owned: {}, equipped: { bike: 'bike:stock', paper: 'paper:classic', trail: 'trail:none', outfit: {} } };
  try {
    const s = JSON.parse(storage.get(SHOP_KEY, '{}')) || {};
    return { owned: { ...(s.owned || {}) }, equipped: { ...base.equipped, ...(s.equipped || {}), outfit: { ...((s.equipped || {}).outfit || {}) } } };
  } catch (e) { return base; }
})();
function saveShop() { storage.set(SHOP_KEY, JSON.stringify(shop)); }
function owned(it) { return it.free || !!shop.owned[it.id]; }
function equippedBike() { return BIKES.find((b) => b.id === shop.equipped.bike) || BIKES[0]; }
function equippedPaper() { return (shop.equipped.paper || 'paper:classic').split(':')[1]; }
function equippedTrail() { return TRAILS.find((t) => t.id === shop.equipped.trail) || TRAILS[0]; }
function outfitOf(r) {
  const list = outfitsFor(r);
  return list.find((o) => o.id === shop.equipped.outfit[r.id]) || list[0];
}
// A rider with their equipped outfit colors (used everywhere the rider is drawn).
function look(r) { const o = outfitOf(r); return { ...r, shirt: o.shirt, pants: o.pants, helmet: o.helmet }; }
function paperSprite() { return SPR['paper_' + equippedPaper()] || SPR.paper; }
function drawPaperAt(x, y, rot) {
  if (equippedPaper() === 'glow') drawSpriteC(SPR.paperHalo, x, y);
  drawSpriteC(paperSprite(), x, y, rot);
}

// --- Trails behind the bike ---
function spawnTrail(dt) {
  if (!gfxHigh()) return;   // low quality: no trails
  const tr = equippedTrail();
  if (!tr.colors || bike.crashed) return;
  game.trailAcc = (game.trailAcc || 0) + dt * CONFIG.trailRate;
  while (game.trailAcc >= 1 && game.trailFx.length < 140) {
    game.trailAcc--;
    const kind = tr.id.split(':')[1], col = pick(tr.colors);
    const p = { kind, color: col, x: bike.x + rand(-4, 4), z: game.dist - PLAYER.hl + rand(-2, 4), h: bike.h + rand(1, 6), vx: 0, vz: 0, vh: 0, life: 0.7, max: 0.7 };
    if (kind === 'smoke') Object.assign(p, { h: bike.h + 2, vh: 10, life: 0.8, max: 0.8 });
    if (kind === 'leaves') Object.assign(p, { vx: rand(-25, 25), vh: rand(10, 30), life: 0.9, max: 0.9 });
    if (kind === 'confetti') Object.assign(p, { vx: rand(-45, 45), vh: rand(30, 70), life: 0.8, max: 0.8 });
    if (kind === 'sparkles') Object.assign(p, { vx: rand(-12, 12), vh: rand(5, 25), life: 0.55, max: 0.55 });
    game.trailFx.push(p);
  }
}
function updateTrailFx(dt) {
  for (const p of game.trailFx) {
    p.x += p.vx * dt; p.z += p.vz * dt;
    if (p.kind === 'leaves') p.x += Math.sin(p.life * 12) * 20 * dt;
    if (p.kind !== 'smoke') p.vh -= (p.kind === 'confetti' ? 140 : 60) * dt;
    p.h = Math.max(0, p.h + p.vh * dt);
    p.life -= dt;
  }
  compact(game.trailFx, (p) => p.life > 0);
}
function drawTrailFx(t) {
  for (const p of game.trailFx) {
    const a = clamp(p.life / p.max, 0, 1), [x, y] = proj(p.x, p.z, p.h);
    const px = Math.round(bx(x)), py = Math.round(by(y));
    pix.fillStyle = p.color;
    if (p.kind === 'smoke') {
      const s = 1 + Math.round((1 - a) * 3);
      pix.globalAlpha = a * 0.6;
      pix.fillRect(px - (s >> 1), py - (s >> 1), s, s);
    } else if (p.kind === 'sparkles') {
      pix.globalAlpha = Math.floor(t * 20 + p.x) % 3 ? a : a * 0.3;
      pix.fillRect(px, py, 1, 1);
      if (a > 0.5) { pix.fillRect(px - 1, py, 3, 1); pix.fillRect(px, py - 1, 1, 3); }
    } else {
      pix.globalAlpha = a;
      pix.fillRect(px, py, p.kind === 'confetti' && Math.floor(t * 10 + p.z) % 2 ? 2 : 1, 1);
    }
  }
  pix.globalAlpha = 1;
}

// --- Previews ---
function makeTrailIcon(tr) {
  const c = makeCanvas(22, 14), g = c.getContext('2d');
  if (!tr.colors) { g.fillStyle = '#4a4f5a'; g.fillRect(4, 6, 14, 2); return c; }
  for (let i = 0; i < 18; i++) {
    g.fillStyle = tr.colors[i % tr.colors.length];
    g.globalAlpha = 1 - i / 22;
    const x = 20 - i, y = 7 + Math.round(Math.sin(i * 1.3) * (tr.id === 'trail:smoke' ? 1 : 4));
    const s = tr.id === 'trail:smoke' ? 2 + (i >> 3) : 1;
    g.fillRect(x, y, s, s);
  }
  return c;
}
function makePaperIcon(id) {
  const src = SPR['paper_' + id.split(':')[1]], c = makeCanvas(15, 11), g = c.getContext('2d');
  if (id === 'paper:glow') g.drawImage(SPR.paperHalo, 1, 1);
  g.drawImage(src, (15 - src.width) >> 1, (11 - src.height) >> 1);
  return c;
}

// --- Shop UI ---
const shopUI = {
  panel: document.getElementById('screen-shop'),
  tabs: document.getElementById('shop-tabs'),
  grid: document.getElementById('shop-grid'),
  coins: document.getElementById('shop-coins'),
  note: document.getElementById('shop-note'),
  msg: document.getElementById('shop-msg'),
  debugBtn: document.getElementById('shop-debug'),
  titleCoins: document.getElementById('title-coins'),
  spinBtn: document.getElementById('spin-btn'),
};
let shopTab = 'outfits';
function updateWalletUI() {
  shopUI.coins.textContent = wallet.toLocaleString('en-US');
  shopUI.titleCoins.textContent = wallet.toLocaleString('en-US');
}
function shopItems(tab) {
  if (tab === 'outfits') return outfitsFor(curRider());
  return { bikes: BIKES, papers: PAPERS, trails: TRAILS }[tab] || [];
}
function isEquipped(it) {
  if (it.id.startsWith('outfit:')) return outfitOf(curRider()).id === it.id;
  return Object.values(shop.equipped).includes(it.id);
}
function equip(it) {
  const [kind] = it.id.split(':');
  if (kind === 'outfit') shop.equipped.outfit[curRider().id] = it.id;
  else shop.equipped[kind] = it.id;
  saveShop();
  applyRider();
  updateTitleRider();
}
function previewFor(it) {
  const [kind] = it.id.split(':');
  if (kind === 'outfit') return cloneCanvas(riderPerson(curRider(), { shirt: it.shirt, pants: it.pants, helmet: it.helmet, bag: true }));
  if (kind === 'bike') return it.cycle ? cycleIcon(it, bikeModel()) : makeBikeIcon(it, bikeModel());
  if (kind === 'paper') return makePaperIcon(it.id);
  return makeTrailIcon(it);
}
function renderShop() {
  updateWalletUI();
  shopUI.tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('sel', b.dataset.tab === shopTab));
  shopUI.debugBtn.classList.toggle('hidden', !debug.hitAreas);
  shopUI.grid.innerHTML = '';
  shopUI.note.textContent = shopTab === 'outfits' ? `Outfits for ${curRider().name}. Cosmetic only.` : shopTab === 'coins' ? (RELEASE_BUILD ? `Paid securely through ${STORE_NAME}.` : 'Real-money purchases (placeholder store).') : shopTab === 'bikes' ? 'Paint jobs fit any bike. Bike models (perks) are earned in the Garage.' : 'Cosmetic only. Same speed and controls.';
  if (shopTab === 'coins') { renderStore(); return; }
  for (const it of shopItems(shopTab)) {
    const card = document.createElement('div');
    card.className = 'shop-item' + (it.ultimate ? ' legend ultimate' : it.legend ? ' legend' : it.rare ? ' rare' : '');
    const pv = previewFor(it);
    pv.className = 'px ' + it.id.split(':')[0];
    card.appendChild(pv);
    const name = document.createElement('span');
    name.className = 'shop-name';
    name.textContent = it.name;
    card.appendChild(name);
    if (it.rare || it.legend) { const r = document.createElement('i'); r.textContent = it.ultimate ? 'ULTIMATE' : it.legend ? 'LEGENDARY' : 'RARE'; card.appendChild(r); }
    const b = document.createElement('button');
    b.type = 'button';
    const price = itemPrice(it);
    if (isEquipped(it)) { b.textContent = 'EQUIPPED'; b.className = 'aud-btn equipped'; b.disabled = true; }
    else if (owned(it)) { b.textContent = 'EQUIP'; b.className = 'aud-btn'; }
    else { b.innerHTML = `BUY <span class="coin-ico"></span>${price.toLocaleString('en-US')}`; b.className = 'aud-btn buy' + (wallet < price ? ' poor' : ''); }
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (owned(it)) { sfx.click(); equip(it); renderShop(); return; }
      if (wallet < price) { shopUI.msg.textContent = `Need ${(price - wallet).toLocaleString('en-US')} more coins.`; return; }
      wallet -= price; saveWallet();
      shop.owned[it.id] = 1; saveShop();
      sfx.mailbox(0);
      shopUI.msg.textContent = `${it.name} unlocked! Tap EQUIP to use it.`;
      renderShop();
    });
    card.appendChild(b);
    shopUI.grid.appendChild(card);
  }
}
// Coin packs + Remove Ads: real-money products, all through Monetization.
function renderStore() {
  for (const p of Object.values(Monetization.PRODUCTS)) {
    const card = document.createElement('div');
    card.className = 'shop-item store';
    const icon = cloneCanvas(p.coins ? SPR.coin : SPR.noAds);
    icon.className = 'px coinpack';
    card.appendChild(icon);
    const name = document.createElement('span');
    name.className = 'shop-name';
    name.textContent = p.title;
    card.appendChild(name);
    const b = document.createElement('button');
    b.type = 'button';
    const have = p.type === 'nonconsumable' && Monetization.owns(p.id);
    b.textContent = have ? 'OWNED' : p.price;
    b.className = 'aud-btn' + (have ? ' equipped' : ' buy');
    b.disabled = have;
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      sfx.click();
      Monetization.purchase(p.id, (prod) => {
        if (prod.coins) {
          if (!RELEASE_BUILD) giveCoins(prod.coins);   // the Play store pays coins through onGrant
          shopUI.msg.textContent = `+${prod.coins.toLocaleString('en-US')} coins!`;
        } else shopUI.msg.textContent = `${prod.title}: done. Thanks!`;
        renderShop();
      }, (why) => {
        if (why === 'cancelled') return;
        shopUI.msg.textContent = why === 'pending' ? `Payment pending. It arrives as soon as ${STORE_NAME} confirms it.`
          : why === 'store unavailable' ? `Could not reach ${STORE_NAME} right now. Try again soon.` : `Purchase failed: ${why}`;
      });
    });
    card.appendChild(b);
    shopUI.grid.appendChild(card);
  }
}
function showShop(tab) {
  game.state = 'menu';
  if (tab) shopTab = tab;
  shopUI.msg.textContent = '';
  renderShop();
  showPanel(shopUI.panel);
}
shopUI.tabs.querySelectorAll('button').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); shopTab = b.dataset.tab; shopUI.msg.textContent = ''; renderShop(); }));
document.getElementById('shop-btn').addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); showShop(); });
document.getElementById('shop-back').addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); showTitle(); });
shopUI.debugBtn.addEventListener('click', (e) => { e.stopPropagation(); giveCoins(5000); shopUI.msg.textContent = 'DEBUG: +5,000 coins'; renderShop(); });
document.querySelectorAll('.restore-btn').forEach((b) => b.addEventListener('click', (e) => {
  e.stopPropagation();
  sfx.click();
  Monetization.restorePurchases((list) => {
    const tag = RELEASE_BUILD ? '' : ' (placeholder)';
    const msg = !list ? `Could not reach ${STORE_NAME}. Check your connection and try again.` : list.length ?`Restored: ${list.join(', ')}${tag}` : `Nothing to restore${tag}`;
    document.querySelectorAll('.restore-msg').forEach((m) => { m.textContent = msg; });
  });
}));
updateWalletUI();

// --- Daily spin (once per real day, after an optional rewarded ad) ---
const spinUI = {
  panel: document.getElementById('screen-spin'),
  wheel: document.getElementById('spin-wheel'),
  result: document.getElementById('spin-result'),
  go: document.getElementById('spin-go'),
};
const today = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
function spunToday() { return storage.get(SPIN_KEY, '') === today(); }
const spin = { angle: 0, spinning: false };
function drawWheel() {
  const c = spinUI.wheel, g = c.getContext('2d'), P = CONFIG.spinPrizes, n = P.length, R = c.width / 2;
  g.clearRect(0, 0, c.width, c.height);
  g.save();
  g.translate(R, R);
  g.rotate(spin.angle);
  const cols = ['#ffd23f', '#2ec4b6', '#ff5a5f', '#3a7bd5', '#f15bb5', '#3fa34d', '#ff8c42', '#9b5de5'];
  for (let i = 0; i < n; i++) {
    g.beginPath(); g.moveTo(0, 0);
    g.arc(0, 0, R - 6, (i / n) * Math.PI * 2 - Math.PI / 2, ((i + 1) / n) * Math.PI * 2 - Math.PI / 2);
    g.closePath(); g.fillStyle = cols[i % cols.length]; g.fill();
    g.strokeStyle = '#1a1c2c'; g.lineWidth = 3; g.stroke();
    g.save();
    g.rotate(((i + 0.5) / n) * Math.PI * 2);
    g.fillStyle = '#1a1c2c'; g.font = `10px ${FONT}`; g.textAlign = 'center';
    g.fillText(P[i].cosmetic ? 'ITEM' : String(P[i].coins), 0, -R + 30);
    g.restore();
  }
  g.restore();
  g.fillStyle = '#1a1c2c'; g.beginPath(); g.arc(R, R, 14, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#f6f3ea'; g.beginPath(); g.moveTo(R - 10, 2); g.lineTo(R + 10, 2); g.lineTo(R, 22); g.closePath(); g.fill();   // pointer
}
function spinUIState() {
  const done = spunToday();
  spinUI.go.disabled = done || spin.spinning;
  spinUI.go.textContent = done ? 'COME BACK TOMORROW' : Monetization.owns('remove_ads') ? '▶ SPIN' : '▶ WATCH AD & SPIN';
  shopUI.spinBtn.textContent = done ? '🎡 SPUN TODAY' : '🎡 DAILY SPIN';
  shopUI.spinBtn.classList.toggle('done', done);
}
function showSpin() {
  game.state = 'menu';
  spinUI.result.textContent = spunToday() ? 'You already spun today.' : Monetization.owns('remove_ads') ? 'One free spin every day.' : 'Optional: watch a short ad for one free spin.';
  spinUIState();
  drawWheel();
  showPanel(spinUI.panel);
}
function randomCosmetic() {
  const pool = [...outfitsFor(curRider()), ...BIKES, ...PAPERS, ...TRAILS].filter((it) => !owned(it) && itemPrice(it) <= CONFIG.spinItemMaxPrice);
  return pool.length ? pick(pool) : null;
}
function doSpin() {
  const P = CONFIG.spinPrizes, idx = P.indexOf(weightedPickObj(P));
  storage.set(SPIN_KEY, today());   // used up as soon as the reward is earned
  achAdd('spins');
  spin.spinning = true;
  spinUIState();
  const n = P.length, start = spin.angle, turns = 5;
  const target = turns * Math.PI * 2 - ((idx + 0.5) / n) * Math.PI * 2;
  const end = start - (start % (Math.PI * 2)) + target, t0 = performance.now(), dur = 3000;
  let finished = false;
  const step = (now) => {
    if (finished) return;
    const k = clamp((now - t0) / dur, 0, 1);
    spin.angle = lerp(start, end, 1 - Math.pow(1 - k, 3));
    drawWheel();
    if (k < 1) { requestAnimationFrame(step); return; }
    finished = true;
    spin.spinning = false;
    const prize = P[idx];
    let text;
    if (prize.cosmetic) {
      const it = randomCosmetic();
      if (it) { shop.owned[it.id] = 1; saveShop(); text = `You won: ${it.name}! (equip it in the shop)`; }
      else { giveCoins(CONFIG.spinFallbackCoins); text = `You won ${CONFIG.spinFallbackCoins} coins!`; }
    } else { giveCoins(prize.coins); text = `You won ${prize.coins} coins!`; }
    spinUI.result.textContent = text;
    sfx.perfect();
    spinUIState();
  };
  requestAnimationFrame(step);
  setTimeout(() => step(t0 + dur), dur + 150);   // finish even if animation frames are paused (hidden tab)
}
function weightedPickObj(list) {
  let r = Math.random() * list.reduce((n, p) => n + p.w, 0);
  for (const p of list) { r -= p.w; if (r <= 0) return p; }
  return list[list.length - 1];
}
spinUI.go.addEventListener('click', (e) => {
  e.stopPropagation();
  if (spunToday() || spin.spinning) return;
  sfx.click();
  Monetization.showRewardedAd('daily_spin', () => doSpin(), () => { spinUI.result.textContent = 'No spin: the ad was closed early.'; });
});
shopUI.spinBtn.addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); showSpin(); });
document.getElementById('spin-back').addEventListener('click', (e) => { e.stopPropagation(); if (spin.spinning) return; sfx.click(); showTitle(); });
spinUIState();

// --- Rewarded placements on the WIPEOUT and end-of-day screens ---
const adUI = {
  keep: document.getElementById('keep-btn'),
  double: document.getElementById('double-btn'),
  overCoins: document.getElementById('over-coins'),
  sumCoins: document.getElementById('sum-coins'),
};
// KEEP RIDING: once per run, carry on from the crash spot with score + combo.
function keepRiding() {
  game.continued = true;
  game.lives = 1;
  Object.assign(bike, { crashed: false, spin: 0, airT: 0, h: 0, invuln: CONFIG.continueInvuln });
  game.obstacles = game.obstacles.filter((o) => o.type === 'streetcar' || Math.abs(o.z - game.dist) > CONFIG.respawnClear);
  pointers.clear();
  input.steerTarget = bike.x;
  game.state = 'playing';
  hideOverlay();
  if (tilt.enabled) calibrateTilt();
  if (audio.settings.music !== 'off') startMusic();
  sfx.dayStart();
}
adUI.keep.addEventListener('click', (e) => {
  e.stopPropagation();
  if (game.state !== 'over' || game.continued || !overUnlocked()) return;
  sfx.click();
  Monetization.showRewardedAd('keep_riding', () => { if (game.state === 'over' && !game.continued) keepRiding(); }, () => {});
});
// DOUBLE COINS: double what was earned today.
adUI.double.addEventListener('click', (e) => {
  e.stopPropagation();
  if (game.state !== 'summary' || game.stats.coinsDoubled) return;
  sfx.click();
  Monetization.showRewardedAd('double_coins', () => {
    const s = game.stats;
    if (s.coinsDoubled) return;
    s.coinsDoubled = true;
    giveCoins(s.coins);
    game.runCoins += s.coins;
    adUI.sumCoins.textContent = `+${s.coins * 2} (x2!)`;
    adUI.double.classList.add('hidden');
    sfx.mailbox(0);
  }, () => {});
});
// Ads pause the music; the game never shows an ad itself.
Monetization.configure({
  testMode: CONFIG.MONETIZATION_TEST_MODE,
  interstitialEvery: CONFIG.interstitialEvery,
  interstitialFreeRuns: CONFIG.interstitialFreeRuns,
  rewardedSeconds: CONFIG.rewardedAdSeconds,
  onAdOpen: () => { pauseMusic(); updatePedalSound(false); },
  onAdClose: () => { if (music.on && game.state !== 'paused') startMusic(); },
  // Google Play purchase confirmed (in the shop, or picked up later at launch).
  onGrant: (prod, announce) => {
    if (prod.coins) giveCoins(prod.coins);
    if (announce) showToast(prod.coins ? `+${prod.coins.toLocaleString('en-US')} coins from your purchase!` : `${prod.title} unlocked. Thanks!`);
    if (shopUI.panel && !shopUI.panel.classList.contains('hidden')) renderShop();
  },
});


// ---------------------------------------------------------------------
// 9e. GARAGE (bike models with perks) + ROAD POWER-UPS
// Bike MODELS have perks and are unlocked by challenges only (never sold).
// PAINT JOBS are cosmetic and sold in the shop; any paint fits any model.
// ---------------------------------------------------------------------
const GARAGE_KEY = 'routeRush.garage';
const weekReached = () => Math.floor(progress.furthest / DAY_NAMES.length) + 1;
const MODELS = [
  { id: 'classic', name: 'CLASSIC', perk: 'Balanced. No perk.' },
  { id: 'bmx', name: 'BMX', perk: 'Hops potholes and cones by itself', goal: 'Finish Week 1', label: 'Weeks finished', prog: () => [Math.min(progress.weeksDone, 1), 1] },
  { id: 'cruiser', name: 'CRUISER', perk: 'Smoother, steadier steering', goal: `Earn ${CONFIG.unlockPerfectDays} Perfect Days`, label: 'Perfect Days', prog: () => [Math.min(progress.perfectDays || 0, CONFIG.unlockPerfectDays), CONFIG.unlockPerfectDays] },
  { id: 'road', name: 'ROAD BIKE', perk: `+${Math.round((CONFIG.roadBikePoints - 1) * 100)}% points, a bit faster`, goal: 'Reach Week 3', label: 'Week', prog: () => [Math.min(weekReached(), 3), 3] },
  { id: 'fat', name: 'FAT TIRE', perk: 'Rides up onto sidewalks and lawns', goal: `Hit ${CONFIG.unlockMailboxes} mailboxes`, label: 'Mailboxes', prog: () => [Math.min(progress.mailboxes || 0, CONFIG.unlockMailboxes), CONFIG.unlockMailboxes] },
  { id: 'ebike', name: 'E-BIKE', perk: `Speed boost + ${CONFIG.eBikeStartTime}s invincible at each day's start`, goal: 'Finish Week 4', label: 'Weeks finished', prog: () => [Math.min(progress.weeksDone, 4), 4] },
];
function modelUnlocked(m) { if (!m.prog) return true; const [a, b] = m.prog(); return a >= b; }
const garage = (() => {
  try { const g = JSON.parse(storage.get(GARAGE_KEY, '{}')) || {}; return { model: g.model || 'classic' }; } catch (e) { return { model: 'classic' }; }
})();
function saveGarage() { storage.set(GARAGE_KEY, JSON.stringify(garage)); }
function bikeModel() {   // the model in use (falls back to Classic if it isn't unlocked)
  const m = MODELS.find((x) => x.id === garage.model);
  return m && modelUnlocked(m) ? m.id : 'classic';
}
const hasModel = (id) => bikeModel() === id;
// Newly unlocked models pop up like new riders.
function checkModelUnlocks(silent) {
  progress.models = progress.models || {};
  let changed = false;
  for (const m of MODELS) {
    if (!m.prog || progress.models[m.id] || !modelUnlocked(m)) continue;
    progress.models[m.id] = 1;
    changed = true;
    if (!silent) unlockQueue.push({ bikeModel: m });
  }
  if (changed) saveProgress();
}

// Side-view icon of a model in a paint job (garage, shop, HUD).
const bikeIconCache = new Map();
function makeBikeIcon(b, model = 'classic') {
  const key = b.id + model;
  if (bikeIconCache.has(key)) return bikeIconCache.get(key);
  const T = b.tire, F = b.frame, B = b.bar;
  const c = spriteFromFn(22, 14, (px0) => {
    const px = (x, y, col) => px0(x, y, col === F ? paintAt(b, x, y) : col);
    const r = model === 'bmx' ? 3.4 : 4.2, inner = model === 'fat' ? 1.6 : model === 'road' ? 3.5 : 2.9, cy = model === 'bmx' ? 10.2 : 9.5;
    const wheel = (cx) => { for (let y = 0; y < 14; y++) for (let x = 0; x < 22; x++) { const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy); if (d <= r && d > inner) px(x, y, T); else if (d <= 0.8) px(x, y, '#9aa0a8'); } };
    wheel(model === 'bmx' ? 6 : 5); wheel(model === 'bmx' ? 16 : 17);
    for (let i = 0; i <= 6; i++) { px(5 + i, 9 - Math.round(i * 0.7), F); px(11 + i, 5 + Math.round(i * 0.55), F); px(8 + Math.round(i * 0.6), 5, F); }
    px(11, 9, F); px(10, 9, F); px(12, 8, F);
    for (let i = 0; i < 4; i++) px(7 + i, model === 'cruiser' ? 2 : 3, PAL.k);   // seat
    if (model === 'cruiser') { px(15, 2, B); px(16, 1, B); px(17, 1, B); px(18, 1, B); px(19, 2, B); px(16, 3, F); px(16, 4, F); }
    else if (model === 'road') { px(16, 3, B); px(17, 3, B); px(18, 4, B); px(18, 5, B); px(16, 4, F); }
    else { px(16, 3, B); px(17, 2, B); px(18, 2, B); px(16, 4, F); }
    if (model === 'ebike') { for (const [x, y] of [[8, 7], [9, 7], [8, 6], [9, 6]]) px(x, y, '#2ec4b6'); px(10, 6, '#ffd23f'); }
    if (model === 'bmx') { px(4, 10, '#9aa0a8'); px(18, 10, '#9aa0a8'); }
  });
  bikeIconCache.set(key, c);
  return c;
}

// CHAMELEON icon: a canvas that keeps switching to the next LEGENDARY look.
function cycleIcon(b, model) {
  const c = cloneCanvas(makeBikeIcon(b, model));
  c.dataset.cycle = b.cycle.join(' ');
  c.dataset.model = model;
  return c;
}
setInterval(() => {
  const k = Math.floor(performance.now() / 1000 / CONFIG.paintCycleTime);
  for (const c of document.querySelectorAll('canvas[data-cycle]')) {
    const ids = c.dataset.cycle.split(' '), src = makeBikeIcon(BIKES.find((b) => b.id === ids[k % ids.length]), c.dataset.model), g = c.getContext('2d');
    g.clearRect(0, 0, c.width, c.height);
    g.drawImage(src, 0, 0);
  }
}, 250);

// Power-up sprites (9x9).
const POWER_PAL = { k: PAL.k, b: '#3a7bd5', B: '#8fbfff', r: '#d64545', g: '#c0c6d0', a: '#ffd23f', Y: '#c9921e', w: '#f7f4ea', c: '#2ec4b6', e: PAL.e };
const POWER_ART = {
  shield: ['..kkkkk..', '.kbBBbbk.', 'kbBbbbbbk', 'kbbbbbbbk', 'kbbbbbbbk', 'kkkkkkkkk', '.kk...kk.', '.........', '.........'],
  magnet: ['.........', 'kkk...kkk', 'krk...krk', 'krk...krk', 'krk...krk', 'krrk.krrk', '.krrrrrk.', '..kkkkk..', 'gg.....gg'],
  double: ['.........', '.........', '.....aaa.', 'a..a....a', '.aa....a.', '.aa...a..', 'a..a.aaaa', '.........', '.........'],
  slowmo: ['..kkkkk..', '.kwwwwwk.', 'kwwwkwwwk', 'kwwwkwwwk', 'kwwwkkwwk', 'kwwwwwwwk', '.kwwwwwk.', '..kkkkk..', '.........'],
  storm: ['.w..w..w.', '.........', 'kkkk.kkkk', 'keeek.eek', 'kkkk.kkkk', '.........', '..kkkkk..', '..keeek..', '..kkkkk..'],
};
for (const k in POWER_ART) SPR['power_' + k] = outlined(spriteFromArt(POWER_ART[k], POWER_PAL));   // dark outline so pickups pop on any road
const POWER_NAMES = { shield: 'SHIELD', magnet: 'MAGNET', double: 'x2 POINTS', slowmo: 'SLOW-MO', storm: 'PAPER STORM' };
const POWER_COLORS = { shield: '#8fbfff', magnet: '#ff5a5f', double: '#ffd23f', slowmo: '#7fd0c4', storm: '#f7f4ea' };

function powerOn(type) { return game.power && game.power.type === type && game.power.t > 0; }

// About one every powerEvery seconds of route riding (the clock carries over
// from day to day), somewhere you can ride into.
function spawnPowerups(dt) {
  if (game.phase !== 'route' || game.tutorial) return;
  game.powerClock += dt;
  if (game.powerClock < game.nextPowerAt) return;
  game.nextPowerAt = game.powerClock + rand(CONFIG.powerEvery[0], CONFIG.powerEvery[1]) * game.plan.powerEvery;
  const z = game.dist + view.bikeY + CONFIG.spawnMargin * 0.5;
  if (z > game.routeEndZ - 150 || nearTrack(z)) { game.nextPowerAt = game.powerClock + 2; return; }
  const xs = [];
  for (let x = L.bikeMinX + 14; x <= L.bikeMaxX - 14; x += 12) xs.push(x);
  xs.sort(() => Math.random() - 0.5);
  const clear = (x) => !game.obstacles.some((o) => o.type !== 'streetcar' && Math.abs(o.x - x) < o.w / 2 + 24 && Math.abs(o.z - z) < o.h / 2 + 60) &&
    !game.ramps.some((r) => Math.abs(r.z - z) < 80);
  const x = xs.find(clear);
  if (x === undefined) { game.nextPowerAt = game.powerClock + 2; return; }   // nothing clear here: try again shortly
  game.powerups.push({ type: weightedPick(CONFIG.powerWeights), x, z, taken: false, seed: Math.random() * 10 });
}
function collectPowerups() {
  for (const p of game.powerups) {
    if (p.taken || Math.abs(p.x - bike.x) > PLAYER.hw + CONFIG.powerPickupR || Math.abs(p.z - game.dist) > PLAYER.hl + CONFIG.powerPickupR * 0.6) continue;
    p.taken = true;
    achAdd('powerups');
    if (p.type === 'shield') game.shield = true;
    else game.power = { type: p.type, t: CONFIG.powerTime[p.type], max: CONFIG.powerTime[p.type] };
    sfx.power(p.type);
    burst(p.x, p.z, POWER_COLORS[p.type], 14, 140);
    popText(POWER_NAMES[p.type] + '!', p.x, p.z + 40, POWER_COLORS[p.type], 20);
  }
  compact(game.powerups, (p) => !p.taken && p.z > game.dist - view.H);
}
// Start screen: what each power-up does (icons are the real pickup sprites).
const POWER_INFO = {
  shield: () => 'Saves you from your next crash. Lasts until it does, or until the day ends.',
  magnet: () => `For ${CONFIG.powerTime.magnet} seconds your papers curve into the nearest subscriber's mailbox: easy big points.`,
  double: () => `Every point counts double for ${CONFIG.powerTime.double} seconds, on the route and the bonus course.`,
  slowmo: () => `For ${CONFIG.powerTime.slowmo} seconds the world slows to ${Math.round(CONFIG.slowmoScale * 100)}% speed. Your steering and throws stay full speed.`,
  storm: () => `For ${CONFIG.powerTime.storm} seconds every throw sends papers to BOTH sides at once.`,
};
function showPowers() {
  game.state = 'menu';
  const list = document.getElementById('power-list');
  list.innerHTML = '';
  for (const k of Object.keys(POWER_INFO)) {
    const row = document.createElement('div');
    row.className = 'power-item';
    const spr = SPR['power_' + k], c = document.createElement('canvas');
    c.width = spr.width; c.height = spr.height;
    c.getContext('2d').drawImage(spr, 0, 0);
    const txt = document.createElement('div');
    txt.innerHTML = `<b></b><span></span>`;
    txt.querySelector('b').textContent = POWER_NAMES[k];
    txt.querySelector('b').style.color = POWER_COLORS[k];
    txt.querySelector('span').textContent = POWER_INFO[k]();
    row.append(c, txt);
    list.appendChild(row);
  }
  showPanel(document.getElementById('screen-powers'));
}
document.getElementById('powers-btn').addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); showPowers(); });
document.getElementById('powers-back').addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); showTitle(); });
document.getElementById('ach-btn').addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); showAchievements(); });
document.getElementById('ach-back').addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); showTitle(); });
document.querySelectorAll('#ach-tabs button').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); achTab = b.dataset.tab; renderAchievements(); }));

function drawPowerup(p, t) {   // floating pickup (drawn in depth order with the world)
  {
    const y = sy(p.z);
    if (y < -40 || y > view.H + 20) return;
    const bob = Math.sin(t * 4 + p.seed) * 3;
    drawSpriteC(SPR.shadowS, p.x, y + 2);
    const [gx, gy] = proj(p.x, p.z, 16 + bob);
    pix.globalAlpha = 0.35 + 0.2 * Math.sin(t * 6 + p.seed);
    pix.fillStyle = POWER_COLORS[p.type];
    ringPixels(p.x, p.z, 13, 9);
    pix.globalAlpha = 1;
    const img = SPR['power_' + p.type];
    pix.drawImage(img, Math.round(bx(gx) - img.width), Math.round(by(gy) - img.height * 2), img.width * 2, img.height * 2);
  }
}
// Visual on the bike for whatever is active.
// LEGENDARY paint: sparkles that twinkle as they circle the bike.
function drawLegendFx(t, x, y, cols) {
  for (let i = 0; i < 6; i++) {
    const an = t * 2.2 + i * 1.047, k = (t * 3 + i * 0.37) % 1;
    if (k > 0.7) continue;
    const sx = Math.round(bx(x + Math.cos(an) * 19)), sy = Math.round(by(y - 22 + Math.sin(an) * 30));
    pix.fillStyle = cols[i % cols.length];
    pix.fillRect(sx, sy, 1, 1);
    if (k > 0.2 && k < 0.5) { pix.fillRect(sx - 1, sy, 3, 1); pix.fillRect(sx, sy - 1, 1, 3); }   // brief star shape
  }
}
function drawPowerFx(t, x, y) {
  const P = (dx, dy, c) => { pix.fillStyle = c; pix.fillRect(Math.round(bx(x + dx)), Math.round(by(y + dy)), 1, 1); };
  if (game.shield) {   // bubble
    pix.globalAlpha = 0.5 + 0.2 * Math.sin(t * 5);
    pix.fillStyle = '#8fbfff';
    for (let a = 0; a < 40; a++) { const an = a / 40 * Math.PI * 2; pix.fillRect(Math.round(bx(x + Math.cos(an) * 24)), Math.round(by(y - 22 + Math.sin(an) * 34)), 1, 1); }
    pix.globalAlpha = 1;
  }
  if (!game.power || game.power.t <= 0) return;
  const type = game.power.type;
  if (type === 'magnet') for (let i = 0; i < 2; i++) { const an = t * 6 + i * Math.PI; P(Math.cos(an) * 20, -22 + Math.sin(an) * 12, i ? '#3a7bd5' : '#ff5a5f'); P(Math.cos(an) * 20 + 2, -22 + Math.sin(an) * 12, i ? '#3a7bd5' : '#ff5a5f'); }
  if (type === 'double') for (let i = 0; i < 6; i++) { const an = t * 3 + i * 1.05; if (Math.floor(t * 10 + i) % 3) P(Math.cos(an) * 18, -24 + Math.sin(an) * 28, '#ffd23f'); }
  if (type === 'slowmo') { pix.globalAlpha = 1 - (t * 1.5 % 1); pix.fillStyle = '#7fd0c4'; ringPixels(bike.x, game.dist, 14 + (t * 1.5 % 1) * 20, 10 + (t * 1.5 % 1) * 14); pix.globalAlpha = 1; }
  if (type === 'storm') for (let i = 0; i < 4; i++) { const an = -t * 7 + i * 1.57; P(Math.cos(an) * 22, -20 + Math.sin(an) * 14, '#f7f4ea'); P(Math.cos(an) * 22 + 2, -20 + Math.sin(an) * 14, '#f7f4ea'); }
}
// Bonus course assist: a paper about to pass close to a target curves into it.
function targetAssist(p) {
  let best = null;
  for (const t of game.targets) {
    if (t.hit || t.side !== p.side || p.lx < t.lx) continue;
    const d = Math.abs(t.z - p.z);
    if (d < CONFIG.targetAssist + CONFIG.targetHalf * CONFIG.BONUS_TARGET_HITBOX_SCALE && (!best || d < Math.abs(best.z - p.z))) best = t;
  }
  if (!best) return;
  const left = Math.max(0.03, (p.lx - best.lx) / CONFIG.throwSpeed);
  p.vz = clamp((best.z - p.z) / left, -260, 260);
}
// Magnet: steer a paper's z toward the nearest subscriber's mailbox on its side.
function magnetPull(p) {
  let best = null;
  for (const h of game.houses) {
    if (h.side !== p.side || !canDeliver(h) || Math.abs(h.mailZ - p.z) > CONFIG.magnetRange) continue;
    if (!best || Math.abs(h.mailZ - p.z) < Math.abs(best.mailZ - p.z)) best = h;
  }
  if (!best) return;
  const left = Math.max(0.04, (p.lx - L.mailboxX) / CONFIG.throwSpeed);
  p.vz = clamp((best.mailZ - p.z) / left, -CONFIG.magnetMaxVz, CONFIG.magnetMaxVz);
}
// HUD: active power-up + countdown bar under the score; shield badge.
function drawPowerHUD(top) {
  let y = top + 74;
  const row = (type, frac) => {
    const img = SPR['power_' + type];
    ctx.drawImage(img, 12, y, 18, 18);
    ctx.font = `8px ${FONT}`;
    textShadowed(POWER_NAMES[type], 36, y + 9, POWER_COLORS[type]);
    if (frac !== null) {
      ctx.fillStyle = 'rgba(10,12,22,0.7)'; ctx.fillRect(36, y + 12, 84, 5);
      ctx.fillStyle = POWER_COLORS[type]; ctx.fillRect(37, y + 13, Math.max(0, 82 * frac), 3);
    }
    y += 22;
  };
  if (game.power && game.power.t > 0) row(game.power.type, game.power.t / game.power.max);
  if (game.shield) row('shield', null);
}

// --- Bigger, outlined player sprite ---
function scaleNN(src, k) {   // nearest-neighbour scale (keeps hard pixels)
  const w = Math.round(src.width * k), h = Math.round(src.height * k), c = makeCanvas(w, h), g = c.getContext('2d');
  const s = src.getContext('2d').getImageData(0, 0, src.width, src.height).data, out = g.createImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = ((Math.min(src.height - 1, Math.floor(y / k))) * src.width + Math.min(src.width - 1, Math.floor(x / k))) * 4, o = (y * w + x) * 4;
    out.data[o] = s[i]; out.data[o + 1] = s[i + 1]; out.data[o + 2] = s[i + 2]; out.data[o + 3] = s[i + 3];
  }
  g.putImageData(out, 0, 0);
  return c;
}
function outlined(src, color = PAL.k) {   // 1px dark outline all round
  const w = src.width + 2, h = src.height + 2, s = src.getContext('2d').getImageData(0, 0, src.width, src.height).data;
  const on = (x, y) => x >= 0 && y >= 0 && x < src.width && y < src.height && s[(y * src.width + x) * 4 + 3] > 0;
  const c = spriteFromFn(w, h, (px) => {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (!on(x - 1, y - 1) && (on(x - 2, y - 1) || on(x, y - 1) || on(x - 1, y - 2) || on(x - 1, y))) px(x, y, color);
    }
  });
  c.getContext('2d').drawImage(src, 1, 1);
  return c;
}
SPR.playerShadow = spriteFromFn(20, 30, (px) => {
  for (let y = 0; y < 30; y++) for (let x = 0; x < 20; x++) {
    const d = ((x + 0.5 - 10) / 10) ** 2 + ((y + 0.5 - 15) / 15) ** 2;
    if (d <= 1) px(x, y, d < 0.55 ? 'rgba(0,0,0,0.42)' : 'rgba(0,0,0,0.26)');
  }
});
SPR.playerGlow = spriteFromFn(30, 42, (px) => {   // soft light pool so the bike reads on any road
  for (let y = 0; y < 42; y++) for (let x = 0; x < 30; x++) {
    const d = ((x + 0.5 - 15) / 15) ** 2 + ((y + 0.5 - 21) / 21) ** 2;
    if (d <= 1) px(x, y, `rgba(255,246,210,${(CONFIG.playerHighlight * (1 - d)).toFixed(3)})`);
  }
});

// --- Garage screen ---
const garUI = {
  panel: document.getElementById('screen-garage'),
  list: document.getElementById('garage-list'),
  preview: document.getElementById('garage-preview'),
  paints: document.getElementById('garage-paints'),
};
function renderGarage() {
  const bk = equippedBike();
  garUI.preview.innerHTML = '';
  const big = bk.cycle ? cycleIcon(bk, bikeModel()) : cloneCanvas(makeBikeIcon(bk, bikeModel()));
  big.className = 'px side';
  garUI.preview.appendChild(big);
  const top = cloneCanvas(SPR.riderA);
  top.className = 'px top';
  garUI.preview.appendChild(top);
  garUI.list.innerHTML = '';
  for (const m of MODELS) {
    const open = modelUnlocked(m), sel = bikeModel() === m.id;
    const card = document.createElement('div');
    card.className = 'garage-item' + (sel ? ' sel' : '') + (open ? '' : ' locked');
    const ic = cloneCanvas(makeBikeIcon(open ? bk : { id: 'lock', frame: '#4a4f5a', bar: '#4a4f5a', tire: '#3a3f4a' }, m.id));
    ic.className = 'px';
    card.appendChild(ic);
    const info = document.createElement('div');
    info.className = 'garage-info';
    info.innerHTML = `<b>${m.name}</b><span>${m.perk}</span>`;
    if (!open) {
      const [a, b] = m.prog();
      info.innerHTML += `<em>🔒 ${m.goal}</em><div class="bar"><i style="width:${Math.round(a / b * 100)}%"></i></div><small>${m.label}: ${a}/${b}</small>`;
    }
    card.appendChild(info);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'aud-btn' + (sel ? ' equipped' : '');
    btn.textContent = sel ? 'RIDING' : open ? 'RIDE' : 'LOCKED';
    btn.disabled = sel || !open;
    btn.addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); garage.model = m.id; saveGarage(); applyRider(); renderGarage(); });
    card.appendChild(btn);
    garUI.list.appendChild(card);
  }
  garUI.paints.innerHTML = '';
  for (const b of BIKES.filter(owned)) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'paint-chip' + (b.id === bk.id ? ' sel' : '');
    chip.title = b.name;
    chip.style.background = b.paint ? `linear-gradient(135deg, ${b.paint.join(', ')})` : b.frame;
    chip.addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); shop.equipped.bike = b.id; saveShop(); applyRider(); renderGarage(); });
    garUI.paints.appendChild(chip);
  }
}
function showGarage() {
  game.state = 'menu';
  renderGarage();
  showPanel(garUI.panel);
}
document.getElementById('garage-btn').addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); showGarage(); });
document.getElementById('garage-back').addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); showTitle(); });
document.getElementById('garage-shop').addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); showShop('bikes'); });


// ---------------------------------------------------------------------
// 9c. RIDERS, CUTSCENES, MEDALS
// Riders are cosmetic only: a palette + hairstyle applied to the bike sprite
// and to a front-view figure used for portraits and cutscenes. Cutscenes are
// small pixel scenes drawn into the art buffer, with a typewriter dialogue
// box on top: tap to advance, SKIP in the corner. Progress (rider, medals,
// cutscenes seen, furthest week) is saved (SaveStore: Preferences in the app, localStorage on the web).
// ---------------------------------------------------------------------
const RIDER_KEY = 'routeRush.rider';
const PROGRESS_KEY = 'routeRush.progress';

// Looks are cosmetic; the skill comes from who they are (story), never how they look.
const RIDERS = [
  { id: 'jada', name: 'JADA', skin: '#5c3a24', hair: '#17110e', style: 'afro', helmet: '#ff8c42', shirt: '#2ec4b6', pants: '#34495e',
    skill: 'sureShot', story: 'Mini-golf champ three summers running.', unlock: 'start' },
  { id: 'marcus', name: 'MARCUS', skin: '#7a4a2c', hair: '#21160f', style: 'locs', helmet: '#d64545', shirt: '#ffd23f', pants: '#2b2b35',
    skill: 'quickArm', story: 'Former Little League pitcher.', unlock: 'start' },
  { id: 'kenji', name: 'KENJI', skin: '#e6b88a', hair: '#15151a', style: 'buzz', helmet: '#ffd23f', shirt: '#3a7bd5', pants: '#4a4a55',
    skill: 'smoothRider', story: 'BMX track regular since age seven.', unlock: 'start' },
  { id: 'mateo', name: 'MATEO', skin: '#c48a5c', hair: '#3a2416', style: 'curly', helmet: '#3fa34d', shirt: '#ff8c42', pants: '#3b4a6b',
    skill: 'dogWhisperer', story: 'Works weekends at the animal shelter.', unlock: 'perfect' },
  { id: 'aaliyah', name: 'AALIYAH', skin: '#8f5b3a', hair: '#1a1210', style: 'braids', helmet: '#9b5de5', shirt: '#f15bb5', pants: '#34495e',
    skill: 'comboKing', story: 'School band drummer. Never loses the beat.', unlock: 'bronze' },
  { id: 'amira', name: 'AMIRA', skin: '#a8714a', hair: '#7a2d4a', style: 'hijab', helmet: '#f7f4ea', shirt: '#3fa3a0', pants: '#2b2b35',
    skill: 'luckyCharm', story: 'Found a four-leaf clover. Twice.', unlock: 'silver' },
  { id: 'emma', name: 'EMMA', skin: '#f8dcc8', hair: '#b5502a', style: 'ponytail', helmet: '#f15bb5', shirt: '#7fd0c4', pants: '#34495e',
    skill: 'hustler', story: 'Runs the busiest lemonade stand on the block.', unlock: 'score' },
  { id: 'ethan', name: 'ETHAN', skin: '#f2c8a0', hair: '#d9b45a', style: 'straight', helmet: '#3a7bd5', shirt: '#d64545', pants: '#2b2b35',
    skill: 'secondWind', story: 'Skinned both knees learning to ride. Kept riding.', unlock: 'week4' },
];
const pct = (f) => Math.round(Math.abs(1 - f) * 100);
const SKILLS = {
  sureShot: { name: 'SURE SHOT', desc: () => `Mailbox hit area ${pct(CONFIG.sureShotMailbox)}% bigger` },
  quickArm: { name: 'QUICK ARM', desc: () => `Throws ${pct(CONFIG.quickArmCooldown)}% faster; papers fly a bit slower` },
  smoothRider: { name: 'SMOOTH RIDER', desc: () => 'Faster, tighter steering (more sensitive)' },
  dogWhisperer: { name: 'DOG WHISPERER', desc: () => 'Dogs sit on the sidewalk instead of chasing' },
  comboKing: { name: 'COMBO KING', desc: () => `Combo builds faster (up to x${CONFIG.comboKingMax}) and survives a miss` },
  luckyCharm: { name: 'LUCKY CHARM', desc: () => `Perfect Day still counts with ${CONFIG.luckyMisses} missed house` },
  hustler: { name: 'HUSTLER', desc: () => `Bonus course points x${CONFIG.hustlerBonus}` },
  secondWind: { name: 'SECOND WIND', desc: () => `Survives ${CONFIG.secondWindPerDay} crash per day` },
};
const UNLOCKS = {
  start: { short: '', text: '', ok: () => true },
  perfect: { short: 'PERFECT DAY', text: 'Get a Perfect Day', ok: () => (progress.perfectDays || 0) > 0 },
  bronze: { short: 'WEEK 1', text: 'Finish Week 1 (bronze medal)', ok: () => !!progress.medals.bronze },
  silver: { short: 'SILVER', text: 'Earn the silver medal (finish Week 2)', ok: () => !!progress.medals.silver },
  score: { short: `${Math.round(CONFIG.unlockScore / 1000)}K PTS`, text: `Score ${CONFIG.unlockScore.toLocaleString('en-US')} in one run`, ok: () => Math.max(best, game.score || 0) >= CONFIG.unlockScore },
  week4: { short: 'WEEK 4', text: 'Reach Week 4', ok: () => progress.furthest >= 3 * DAY_NAMES.length },
};
// 9x9 skill icons
const ICON_PAL = { r: '#d64545', w: '#f7f4ea', a: '#ffd23f', Y: '#c9921e', b: '#3a7bd5', B: '#8fbfff', d: '#c9894f', t: '#2ec4b6', g: '#3fa34d', G: '#7fd06a', k: '#1a1c2c' };
const SKILL_ART = {
  sureShot: ['..rrrrr..', '.r.....r.', 'r..www..r', 'r.w...w.r', 'r.w.r.w.r', 'r.w...w.r', 'r..www..r', '.r.....r.', '..rrrrr..'],
  quickArm: ['.....aaa.', '....aaa..', '...aaa...', '..aaaaaa.', '....aaa..', '...aaa...', '..aaa....', '.aa......', '.a.......'],
  smoothRider: ['.........', '..tt.....', '.t..t...t', 't....ttt.', '.........', '..tt.....', '.t..t...t', 't....ttt.', '.........'],
  dogWhisperer: ['..d...d..', '.ddd.ddd.', '..d...d..', 'd.......d', 'dd.ddd.dd', '..ddddd..', '.ddddddd.', '.ddddddd.', '..dd.dd..'],
  comboKing: ['.........', 'a...a...a', 'aa.aaa.aa', 'aaaaaaaaa', 'aaraaaraa', 'aaaaaaaaa', 'YYYYYYYYY', '.........', '.........'],
  luckyCharm: ['.gg...gg.', 'gGgg.gGgg', 'gggg.gggg', '.ggg.ggg.', '....g....', '.ggg.ggg.', 'gggg.gggg', 'gGgg.gggg', '.gg..g...'],
  hustler: ['..aaaaa..', '.aaaYaaa.', 'aaaYYYaaa', 'aYYYYYYYa', 'aaYYYYYaa', 'aaYYaYYaa', 'aYaaaaaYa', '.aaaaaaa.', '..aaaaa..'],
  secondWind: ['bbbbbbbbb', 'bBBbbbbbb', 'bBbbbbbbb', 'bbbbbbbbb', '.bbbbbbb.', '.bbbbbbb.', '..bbbbb..', '...bbb...', '....b....'],
};
for (const k in SKILL_ART) SPR['skill_' + k] = spriteFromArt(SKILL_ART[k], ICON_PAL);
function hairShade(hex) {   // texture color: lighter for dark hair, darker for light hair
  const n = parseInt(hex.slice(1), 16), lum = 0.3 * (n >> 16) + 0.59 * ((n >> 8) & 255) + 0.11 * (n & 255);
  return lum < 90 ? shade(hex, 1.25) : shade(hex, 0.72);
}

// Hair seen from above/behind on the bike sprite: [row, col, pixels] over
// RIDER_TOP (spaces leave the pixel alone). Ponytail has a sway frame.
const TOP_HAIR = {
  buzz: [],
  straight: [[7, 4, 'hhhh'], [8, 5, 'hh']],
  afro: [[3, 4, 'h  h'], [4, 3, 'h    h'], [5, 3, 'h    h'], [6, 3, 'h    h'], [7, 3, 'hhhhhh'], [8, 4, 'hhhh']],
  locs: [[7, 4, 'hhhh'], [8, 4, 'hHhH'], [9, 4, 'hHhH'], [10, 4, 'h H ']],
  braids: [[7, 4, 'hhhh'], [8, 4, 'H  H'], [9, 4, 'h  h'], [10, 4, 'H  H'], [11, 4, 'a  a']],
  curly: [[5, 3, 'h    h'], [6, 3, 'H    H'], [7, 4, 'hHhH'], [8, 4, 'HhHh'], [9, 5, 'h']],
  hijab: [[4, 3, 'j    j'], [5, 3, 'j    j'], [6, 3, 'j    j'], [7, 3, 'jjjjjj'], [8, 3, 'jJJJJj'], [9, 4, 'JJJJ']],
  ponytail: [[7, 5, 'hh'], [8, 5, 'h'], [9, 4, 'H'], [10, 4, 'h']],
  ponytailB: [[7, 5, 'hh'], [8, 6, 'h'], [9, 7, 'H'], [10, 7, 'h']],
};
function riderTopSprite(r0, frame, step = 0, bk = equippedBike()) {
  const r = look(r0);
  const rows = SPRITE_ART[frame ? 'riderB' : 'riderA'].map((row) => row.split(''));
  for (let y = RIDER_TOP.length; y <= RIDER_TOP.length + 3; y++) rows[y] = rows[y].map((ch) => (ch === 'w' ? 'f' : ch));   // frame + rear fender in the bike color
  rows[1] = rows[1].map((ch) => (ch === 'w' ? 'f' : ch));   // front fender
  const set = (y, str) => { rows[y] = str.split(''); }, B = RIDER_TOP.length + 3;   // B = first rear-wheel row
  switch (bikeModel()) {
    case 'fat': set(0, '....kkkk....'); set(1, '....ffff....'); set(B, '...kffffk...'); set(B + 1, '...kwwwwk...'); set(B + 2, '....kkkk....'); break;
    case 'bmx': rows[B + 1][3] = 'g'; rows[B + 1][8] = 'g'; break;
    case 'cruiser': set(2, 'kggggwwggggk'); break;
    case 'road': set(2, '..kggwwggk..'); break;
    case 'ebike': rows[RIDER_TOP.length][5] = 'b'; rows[RIDER_TOP.length][6] = 'b'; rows[RIDER_TOP.length + 1][5] = 'b'; rows[RIDER_TOP.length + 1][6] = 'B'; break;
  }
  for (const [y, x, str] of TOP_HAIR[r.style === 'ponytail' && frame ? 'ponytailB' : r.style]) {
    for (let i = 0; i < str.length; i++) if (str[i] !== ' ') rows[y][x + i] = str[i];
  }
  const pal = {
    ...PAL, s: r.skin, c: r.helmet, o: r.shirt, O: shade(r.shirt, 0.78), n: r.pants,
    h: r.hair, H: hairShade(r.hair), j: r.hair, J: shade(r.hair, 0.75),
    f: bk.frame, g: bk.bar, w: bk.tire, b: '#2ec4b6', B: '#ffd23f',
  };
  if (bk.paint) {   // LEGENDARY: each frame pixel gets its own color (digits = paint colors)
    bk.paint.forEach((col, i) => { pal[i] = col; });
    rows.forEach((row, y) => row.forEach((ch, x) => { if (ch === 'f') row[x] = String(paintIndex(bk, x, y, step)); }));
  }
  return spriteFromArt(rows.map((row) => row.join('')), pal);
}

// Front-view figure, 16x26 art pixels (+1 outline). Options: skin, hair,
// style, helmet, shirt, pants, suit (torso color; jacket: sleeves too), tie,
// sash, glasses, mustache, bag, medal, armsUp, back (seen from behind).
const SKIN_TONES = ['#f8dcc8', '#f2c8a0', '#e0ac7e', '#c48a5c', '#a8714a', '#8f5b3a', '#6e4a32', '#5c3a24'];
const personCache = new Map();
function makePerson(o) {
  const key = JSON.stringify(o);
  if (personCache.has(key)) return personCache.get(key);
  const W = 18, H = 28, g = new Array(W * H);
  const set = (x, y, c) => { if (c && x >= 0 && x < 16 && y >= 0 && y < 26) g[(y + 1) * W + x + 1] = c; };
  const rect = (x0, y0, x1, y1, c) => { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) set(x, y, c); };
  const ell = (cx, cy, rx, ry, c, c2) => {
    for (let y = 0; y < 26; y++) for (let x = 0; x < 16; x++) {
      if (((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2 <= 1) set(x, y, c2 && (x * 2 + y) % 5 === 0 ? c2 : c);
    }
  };
  const skin = o.skin, hair = o.hair, hair2 = hairShade(hair), st = o.style;
  const hasHair = !['bald', 'buzz', 'short'].includes(st);

  // Hair behind the head
  if (st === 'afro') ell(8, 6.5, 7.6, 6.8, hair, hair2);
  else if (st === 'curly') ell(8, 6.5, 6.4, 6.2, hair, hair2);
  else if (st === 'locs') { rect(3, 3, 12, 8, hair); for (let x = 3; x <= 12; x++) for (let y = 9; y <= 14 + (x % 3); y++) set(x, y, x % 2 ? hair : hair2); }
  else if (st === 'braids') { rect(3, 3, 12, 9, hair); for (let y = 10; y <= 17; y++) { set(3, y, y % 2 ? hair : hair2); set(12, y, y % 2 ? hair : hair2); } set(3, 18, '#ffd23f'); set(12, 18, '#ffd23f'); }
  else if (st === 'straight') { rect(3, 3, 12, 14, hair); rect(3, 6, 3, 14, hair2); rect(12, 6, 12, 14, hair2); }
  else if (st === 'ponytail') { rect(3, 3, 12, 8, hair); for (const [x, y] of [[13, 5], [13, 6], [14, 7], [14, 8], [14, 9], [14, 10], [13, 11], [14, 11], [13, 12]]) set(x, y, hair); set(13, 5, '#ffd23f'); }
  else if (st === 'hijab') { rect(3, 3, 12, 14, hair); rect(2, 12, 13, 15, hair); }

  // Head
  const headC = o.back && hasHair ? hair : skin;
  rect(5, 4, 10, 11, headC); rect(4, 5, 11, 10, headC);
  if (['buzz', 'short', 'bald', 'ponytail'].includes(st)) { set(3, 8, skin); set(12, 8, skin); }   // ears
  if (st === 'hijab') { rect(4, 4, 11, 5, hair); rect(4, 6, 4, 11, hair); rect(11, 6, 11, 11, hair); rect(5, 12, 10, 12, hair); if (o.back) rect(5, 6, 10, 11, hair); }
  if (o.helmet) {
    const hc = o.helmet;
    rect(5, 1, 10, 1, hc); rect(4, 2, 11, 2, hc); rect(3, 3, 12, 4, hc); rect(3, 5, 12, 5, shade(hc, 0.72));
    rect(7, 1, 8, 4, shade(hc, 0.85)); set(5, 2, shade(hc, 1.5)); set(4, 3, shade(hc, 1.5));
    if (hasHair && st !== 'hijab' && st !== 'afro') { set(4, 6, hair); set(11, 6, hair); }
  } else if (st === 'bald') { rect(4, 6, 4, 8, hair); rect(11, 6, 11, 8, hair); }
  else if (st !== 'hijab') {
    rect(5, 3, 10, 3, hair); rect(4, 4, 11, 4, hair); set(4, 5, hair); set(11, 5, hair);
    if (hasHair) rect(5, 5, 7, 5, hair);   // fringe
  }
  if (!o.back) {
    set(6, 8, PAL.k); set(9, 8, PAL.k);
    set(5, 9, shade(skin, 1.12)); set(10, 9, shade(skin, 1.12));
    set(7, 10, '#8a3b3b'); set(8, 10, '#8a3b3b');
    if (o.glasses) { rect(5, 7, 7, 9, PAL.k); rect(8, 7, 10, 9, PAL.k); set(6, 8, '#bfe3ff'); set(9, 8, '#bfe3ff'); }
    if (o.mustache) rect(6, 10, 9, 10, hair);
  }
  rect(7, 12, 8, 12, st === 'hijab' ? hair : skin);   // neck

  // Body
  const sh = o.shirt, torso = o.suit || sh, sleeve = o.jacket ? o.suit : sh;
  rect(4, 13, 11, 19, torso); rect(4, 13, 4, 19, shade(torso, 0.78)); rect(11, 13, 11, 19, shade(torso, 0.78));
  if (o.suit && !o.back) { set(7, 13, '#f7f4ea'); set(8, 13, '#f7f4ea'); if (o.tie) rect(7, 14, 8, 17, o.tie); }
  if (st === 'hijab') rect(3, 13, 12, 15, hair);
  if (o.sash && !o.back) for (let i = 0; i < 8; i++) { const y = 13 + Math.round(i * 0.85); set(4 + i, y, o.sash); set(4 + i, y + 1, shade(o.sash, 0.8)); }
  if (o.armsUp) {
    rect(2, 10, 3, 13, sleeve); rect(1, 7, 2, 9, sleeve); rect(1, 5, 2, 6, skin);   // arms up in a V
    rect(12, 10, 13, 13, sleeve); rect(13, 7, 14, 9, sleeve); rect(13, 5, 14, 6, skin);
  } else {
    rect(2, 13, 3, 18, sleeve); rect(12, 13, 13, 18, sleeve); rect(2, 19, 3, 19, skin); rect(12, 19, 13, 19, skin);
  }
  const fill = o.bag ? 4 : o.satchel;   // satchel across the body, bulging as papers go in
  if (fill !== undefined && fill !== null && !o.back) {
    for (let i = 0; i < 6; i++) set(5 + i, 13 + i, PAL.Y);   // strap over the shoulder
    if (fill === 0) { rect(11, 18, 13, 21, PAL.y); rect(11, 18, 13, 18, PAL.Y); }   // empty: flat
    else {
      rect(11, 17, 14, 21, PAL.y); rect(11, 17, 14, 17, PAL.Y);
      if (fill >= 2) rect(15, 18, 15, 20, PAL.y);
      if (fill >= 4) rect(10, 18, 10, 20, PAL.y);
      set(12, 16, PAL.e);
      if (fill >= 3) set(13, 16, PAL.e);
      if (fill >= 4) set(12, 15, PAL.e);
    }
  }
  if (o.medal && !o.back) {
    set(6, 13, '#d64545'); set(7, 14, '#d64545'); set(9, 13, '#3a7bd5'); set(8, 14, '#3a7bd5');
    rect(6, 15, 9, 17, o.medal); set(7, 15, shade(o.medal, 1.45)); set(9, 17, shade(o.medal, 0.7));
  }
  const pants = o.pants;
  rect(4, 20, 11, 20, shade(pants, 0.7)); rect(4, 21, 11, 21, pants); rect(4, 22, 6, 24, pants); rect(9, 22, 11, 24, pants);
  rect(3, 25, 6, 25, '#3a3a40'); rect(9, 25, 12, 25, '#3a3a40');

  const c = spriteFromFn(W, H, (px) => {
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const col = g[y * W + x];
      if (col) px(x, y, col);
      else if (g[y * W + x - 1] && x > 0 || g[y * W + x + 1] && x < W - 1 || g[(y - 1) * W + x] || g[(y + 1) * W + x]) px(x, y, PAL.k);
    }
  });
  personCache.set(key, c);
  return c;
}
function riderPerson(r0, extra) { const r = look(r0); return makePerson({ skin: r.skin, hair: r.hair, style: r.style, helmet: r.helmet, shirt: r.shirt, pants: r.pants, ...extra }); }

// Head-and-shoulders portrait for the select screen (its own canvas).
function makePortrait(r, bg) {
  const src = riderPerson(r, {}), c = makeCanvas(18, 18), g = c.getContext('2d');
  g.fillStyle = bg; g.fillRect(0, 0, 18, 18);
  g.drawImage(src, 0, 0, 18, 18, 0, 1, 18, 18);
  return c;
}

// Medal icon 14x20; locked = gray silhouette.
function makeMedal(color, locked) {
  return spriteFromFn(14, 20, (px) => {
    const rib = locked ? ['#4a4f5a', '#3e434d'] : ['#d64545', '#3a7bd5'];
    for (let y = 0; y < 8; y++) { px(3 + (y >> 1), y, rib[0]); px(4 + (y >> 1), y, rib[0]); px(10 - (y >> 1), y, rib[1]); px(9 - (y >> 1), y, rib[1]); }
    const main = locked ? '#5a5f6a' : color, dark = locked ? '#3e434d' : shade(color, 0.68), lite = locked ? '#5a5f6a' : shade(color, 1.45);
    for (let y = 8; y < 20; y++) for (let x = 0; x < 14; x++) {
      const d = ((x + 0.5 - 7) / 6) ** 2 + ((y + 0.5 - 14) / 6) ** 2;
      if (d <= 1) px(x, y, d > 0.62 ? dark : (x < 7 && y < 13 ? lite : main));
    }
    if (!locked) for (const [x, y] of [[7, 11], [6, 13], [7, 13], [8, 13], [5, 13], [9, 13], [6, 14], [7, 14], [8, 14], [6, 15], [8, 15]]) px(x, y, lite);   // star
  });
}
const MEDALS = [
  { id: 'bronze', name: 'BRONZE', week: 1, color: '#cd7f32' },
  { id: 'silver', name: 'SILVER', week: 2, color: '#c9d1da' },
  { id: 'gold', name: 'GOLD', week: 3, color: '#ffd23f' },
];
SPR.key = spriteFromArt([
  '.aaa..............',
  'a...a.............',
  'a...aaaaaaaaaaaaaa',
  'a...a........a.a.a',
  '.aaa.........a.a..',
], { a: '#ffd23f' });

// --- Saved choices + progress ---
const progress = (() => {
  const base = { seen: {}, medals: {}, furthest: 0, weeksDone: 0, perfectDays: 0, unlocked: {}, hazardsSeen: {} };
  try {
    const saved = JSON.parse(storage.get(PROGRESS_KEY, '{}')), p = { ...base, ...saved };
    if (!saved.hazardsSeen && p.weeksDone >= 1) p.hazardsSeen = Object.fromEntries(Object.keys(CONFIG.DIFFICULTY.unlockDay).map((k) => [k, 1]));
    for (const k of ['seen', 'medals', 'unlocked', 'hazardsSeen']) if (!p[k] || typeof p[k] !== 'object') p[k] = {};
    return p;
  } catch (e) { return base; }
})();
function saveProgress() { storage.set(PROGRESS_KEY, JSON.stringify(progress)); }
function isUnlocked(r) { return r.unlock === 'start' || !!progress.unlocked[r.id]; }
// Newly earned riders get a short pop-up (queued; shown outside cutscenes).
const unlockQueue = [];
function checkUnlocks(silent) {
  let changed = false;
  for (const r of RIDERS) {
    if (isUnlocked(r) || !UNLOCKS[r.unlock].ok()) continue;
    progress.unlocked[r.id] = 1;
    changed = true;
    if (!silent) unlockQueue.push(r);
  }
  if (changed) saveProgress();
  checkModelUnlocks(silent);
}
checkUnlocks(true);   // progress from before unlocks existed counts
let rider = RIDERS.find((r) => r.id === storage.get(RIDER_KEY, '') && isUnlocked(r)) || null;
function curRider() { return rider || RIDERS[0]; }
function riderHas(skill) { return curRider().skill === skill; }
function applyRider() {
  const r = curRider();
  SPR.riderA = riderTopSprite(r, 0);
  SPR.riderB = riderTopSprite(r, 1);
  SPR.riderBigA = outlined(scaleNN(SPR.riderA, CONFIG.PLAYER_SCALE));   // gameplay: bigger + 1px dark outline
  SPR.riderBigB = outlined(scaleNN(SPR.riderB, CONFIG.PLAYER_SCALE));
  // LEGENDARY paint: per look, a pair of sprites for each animation step, its glow and sparkles.
  // CHAMELEON has one look per LEGENDARY paint and switches between them.
  const bk = equippedBike(), looks = bk.cycle ? bk.cycle.map((id) => BIKES.find((b) => b.id === id)) : bk.aura ? [bk] : [];
  SPR.bikeLooks = looks.map((b) => ({
    anim: b.paint.map((_, i) => [0, 1].map((f) => outlined(scaleNN(riderTopSprite(r, f, i, b), CONFIG.PLAYER_SCALE)))),
    glow: spriteFromFn(30, 42, (px) => {
      for (let y = 0; y < 42; y++) for (let x = 0; x < 30; x++) {
        const d = ((x + 0.5 - 15) / 15) ** 2 + ((y + 0.5 - 21) / 21) ** 2;
        if (d <= 1) px(x, y, `rgba(${b.aura},${(0.5 * (1 - d)).toFixed(3)})`);
      }
    }),
    spark: b.spark,
  }));
}
applyRider();
function noteFurthest() {   // called each new day
  const n = (game.week - 1) * DAY_NAMES.length + game.day;
  if (n > progress.furthest) { progress.furthest = n; saveProgress(); }
}
// A week was finished: award its medal, return the cutscene to play (or null).
function weekDone(w) {
  const m = MEDALS.find((md) => md.week === w);
  if (m) progress.medals[m.id] = 1;
  progress.weeksDone = Math.max(progress.weeksDone, w);
  achBest('weeks', progress.weeksDone);
  const id = 'week' + w;
  const play = !progress.seen[id];
  progress.seen[id] = 1;
  saveProgress();
  checkUnlocks();
  return play ? id : null;
}

// --- Cutscene scripts ---
// Each step: one line of dialogue + what the scene shows. Short on purpose.
const MAYOR = { skin: '#c99a6e', hair: '#b8bcc6', style: 'short', suit: '#2d3a4a', jacket: true, shirt: '#f7f4ea', tie: '#d64545', sash: '#ffd23f', mustache: true, pants: '#2d3a4a' };
const BOSS = { skin: '#6e4a32', hair: '#9aa0a8', style: 'bald', glasses: true, shirt: '#f7f4ea', suit: '#7a4a28', tie: '#3a7bd5', pants: '#3b3b44' };
function cutsceneScript(id) {
  const me = curRider().name;
  if (id === 'intro') return { scene: 'office', steps: [
    { who: 'BOSS', text: 'So you\'re the new carrier! Welcome to the Daily Route.' },
    { who: 'BOSS', text: 'Seven neighborhoods. Every morning. Rain or shine.' },
    { who: 'BOSS', text: 'First, your satchel. Catch!', satchel: true },
    { who: 'BOSS', text: 'And your papers...', papers: true },
    { who: 'BOSS', text: 'Kansas City\'s counting on you. Don\'t miss a porch.' },
    { who: me, text: 'I won\'t let you down!', cheer: true },
  ] };
  if (id === 'week1') return { scene: 'stage', steps: [
    { who: '', text: 'One week later... a ceremony downtown!' },
    { who: 'MAYOR', text: 'Every porch, every morning. This city noticed.' },
    { who: 'MAYOR', text: 'For outstanding delivery service to Kansas City!', medal: 'bronze', pin: true },
    { who: me, text: 'Thank you! See you on the route!', medal: 'bronze', cheer: true },
  ] };
  if (id === 'week2') return { scene: 'stage', steps: [
    { who: 'MAYOR', text: 'Two weeks! The porches have never looked happier.' },
    { who: 'MAYOR', text: 'Please accept this silver medal...', medal: 'silver', pin: true },
    { who: 'MAYOR', text: '...and the Key to the City!', medal: 'silver', key: true },
    { who: me, text: 'Does it open the newspaper office?', medal: 'silver', key: true, cheer: true },
  ] };
  if (id === 'week3') return { scene: 'stage', steps: [
    { who: 'MAYOR', text: 'Three weeks! Kansas City has never been better read.' },
    { who: 'MAYOR', text: 'The gold medal. You earned every inch of it.', medal: 'gold', pin: true },
    { who: '', text: 'And the whole city came out for a parade!', medal: 'gold', parade: true },
    { who: me, text: 'Same time tomorrow, everybody!', medal: 'gold', parade: true },
  ] };
  const n = parseInt(id.slice(4), 10) || 4;
  return { scene: 'party', week: n, steps: [
    { who: '', text: `WEEK ${n} COMPLETE!` },
    { who: me, text: pick(['On to the next one!', 'Papers never sleep!', 'Fresh week, fresh porches!', 'Kansas City, here I come again!']), cheer: true },
  ] };
}
const CUTSCENE_TITLES = { intro: 'THE NEW HIRE', week1: 'BRONZE', week2: 'SILVER + KEY', week3: 'GOLD PARADE' };

const cs = { id: '', script: null, step: 0, typed: 0, stepT: 0, t: 0, done: null, lastBlip: 0 };
function playCutscene(id, done) {
  Object.assign(cs, { id, script: cutsceneScript(id), step: 0, typed: 0, stepT: 0, t: 0, done, lastBlip: 0, caught: false, thumps: 0 });
  progress.seen[id] = 1;
  saveProgress();
  game.state = 'cutscene';
  pointers.clear();
  hideOverlay();
  if (audio.settings.music !== 'off') startMusic();   // still inside the tap that got us here
  stepSound();
}
function stepSound() {
  const st = cs.script.steps[cs.step];
  if (st.pin) setTimeout(() => sfx.perfect(), 350);
  else if (st.key || (st.parade && cs.step > 0 && !cs.script.steps[cs.step - 1].parade)) sfx.clear();
  else if (cs.script.scene === 'party' && cs.step === 0) sfx.perfect();
}
function updateCutscene(dt) {
  cs.t += dt; cs.stepT += dt;
  if (cs.id === 'intro') {
    const st = cs.script.steps[cs.step], b = introBag();
    if (st.satchel && b.worn && !cs.caught) { cs.caught = true; sfx.property(0); }
    if (st.papers && b.fill > cs.thumps) { cs.thumps = b.fill; sfx.property(b.fill); sfx.blip(b.fill, 0.06); }
  }
  const text = cs.script.steps[cs.step].text;
  if (cs.typed < text.length) {
    cs.typed = Math.min(text.length, cs.typed + dt * CONFIG.typeSpeed);
    if (cs.t - cs.lastBlip > 0.07 && text[Math.floor(cs.typed) - 1] !== ' ') { cs.lastBlip = cs.t; sfx.type(); }
  }
}
function advanceCutscene() {
  const text = cs.script.steps[cs.step].text;
  if (cs.typed < text.length) { cs.typed = text.length; return; }
  if (cs.step + 1 >= cs.script.steps.length) { endCutscene(); return; }
  cs.step++; cs.typed = 0; cs.stepT = 0;
  stepSound();
}
function endCutscene() {
  if (game.state !== 'cutscene') return;
  const done = cs.done;
  cs.done = null;
  game.state = 'menu';
  if (done) done();
}
function skipRect() { return { x: view.W - 78, y: view.safeTop + 10, w: 68, h: 28 }; }
function cutsceneTap(x, y) {
  const r = skipRect();
  if (x >= r.x - 8 && x <= r.x + r.w + 8 && y >= r.y - 8 && y <= r.y + r.h + 8) { sfx.click(); endCutscene(); return; }
  advanceCutscene();
}

// Intro hand-off: one empty satchel tossed and caught, then the papers go in
// one at a time. Worked out from the step + time, so skipping ahead or going
// to the next line never replays a toss.
const SATCHEL = { flight: 0.6, papers: 4, first: 0.3, gap: 0.5, paperFlight: 0.45 };
function introBag() {
  const steps = cs.script.steps, ts = steps.findIndex((x) => x.satchel), tp = steps.findIndex((x) => x.papers);
  const out = { worn: false, fill: 0, satchelK: -1, flying: [] };
  if (cs.step < ts) return out;
  if (cs.step === ts) {
    const k = cs.stepT / SATCHEL.flight;
    if (k < 1) out.satchelK = k; else out.worn = true;
    return out;
  }
  out.worn = true;
  if (cs.step > tp) { out.fill = SATCHEL.papers; return out; }
  for (let i = 0; i < SATCHEL.papers; i++) {
    const k = (cs.stepT - SATCHEL.first - i * SATCHEL.gap) / SATCHEL.paperFlight;
    if (k >= 1) out.fill++;
    else if (k >= 0) out.flying.push(k);
  }
  return out;
}

// --- Cutscene drawing (art-pixel coordinates in the buffer) ---
const DIALOG_H = 150;
function cr(x, y, w, h, c) { pix.fillStyle = c; pix.fillRect(PAD + Math.round(x), PAD + Math.round(y), Math.round(w), Math.round(h)); }
function cimg(img, x, y, s = 1) { pix.drawImage(img, PAD + Math.round(x), PAD + Math.round(y), img.width * s, img.height * s); }
const CONFETTI = ['#ffd23f', '#ff5a5f', '#2ec4b6', '#3a7bd5', '#f15bb5', '#ffffff', '#7fd0c4'];
function confetti(t, AW, SH, n) {
  for (let i = 0; i < n; i++) {
    const sp = 18 + hash(i, 2) * 30, y = (t * sp + hash(i, 3) * SH) % SH - 4;
    const x = (hash(i, 1) * AW + Math.sin(t * 2 + i) * 4 + AW) % AW;
    cr(x, y, (i + Math.floor(t * 6)) % 3 ? 2 : 1, 2, CONFETTI[i % CONFETTI.length]);
  }
}
const crowdCache = [];
function crowdPerson(i, up) {
  const k = i % 12;
  if (!crowdCache[k]) {
    const rng = mulberry32(900 + k * 37);
    const styles = ['afro', 'curly', 'straight', 'short', 'ponytail', 'braids', 'hijab', 'locs', 'bald', 'buzz'];
    const base = {
      skin: pickR(SKIN_TONES, rng), hair: pickR(['#17110e', '#3a2416', '#6b4226', '#d9b45a', '#b5502a', '#2a2a30', '#9aa0a8', '#7a2d4a', '#2f6db5'], rng),
      style: pickR(styles, rng), shirt: pickR(['#ff5a5f', '#2ec4b6', '#ffd23f', '#9b5de5', '#3a7bd5', '#ff8c42', '#3fa34d', '#f15bb5'], rng), pants: '#34495e', back: true,
    };
    crowdCache[k] = [makePerson(base), makePerson({ ...base, armsUp: true })];
  }
  return crowdCache[k][up ? 1 : 0];
}
// Rows of cheering heads seen from behind, bobbing; only the top shows.
function drawCrowdRow(t, AW, y, seed, cheer) {
  for (let i = 0; i < 9; i++) {
    const x = i * 26 - 12 + ((seed * 13) % 17);
    const up = cheer && Math.floor(t * 3 + hash(i, seed) * 4) % 2 === 0;
    const bob = Math.round(Math.abs(Math.sin(t * 6 + i * 1.7 + seed)) * (cheer ? 3 : 1));
    cimg(crowdPerson(i + seed * 3, up), x, y - bob, 2);
  }
}
function drawSkyline(AW, base, cols) {   // generic downtown silhouette, no real buildings
  for (let i = 0; i < 12; i++) {
    const w = 14 + Math.floor(hash(i, 5) * 14), h = 30 + Math.floor(hash(i, 6) * 60), x = i * 18 - 6;
    cr(x, base - h, w, h, cols[i % cols.length]);
    for (let wy = base - h + 4; wy < base - 4; wy += 6) for (let wx = x + 3; wx < x + w - 2; wx += 5) {
      if (hash(wx, wy) > 0.45) cr(wx, wy, 2, 3, '#ffe9a8');
    }
  }
}

function sceneOffice(t, st, AW, SH) {
  const floorY = Math.round(SH * 0.78);
  cr(0, 0, AW, floorY, '#7c6a58');                    // wall
  cr(0, floorY - 24, AW, 24, '#5e4c3c');              // wainscot
  cr(0, floorY - 25, AW, 1, '#a08870');
  // Window with a city view
  const wx = 18, wy = Math.round(SH * 0.12), ww = 74, wh = Math.round(SH * 0.34);
  cr(wx - 3, wy - 3, ww + 6, wh + 6, '#3b2c22');
  cr(wx, wy, ww, wh, '#8fc8e8');
  pix.save(); pix.beginPath(); pix.rect(PAD + wx, PAD + wy, ww, wh); pix.clip();
  drawSkyline(AW, wy + wh, ['#5b6b80', '#4a586b', '#6a7a90']);
  pix.restore();
  cr(wx + ww / 2 - 1, wy, 2, wh, '#3b2c22'); cr(wx, wy + wh / 2 - 1, ww, 2, '#3b2c22');
  // Masthead sign for the (made-up) paper
  cr(112, wy, 72, 20, '#f7f4ea'); cr(112, wy + 20, 72, 2, '#1a1c2c');
  for (let i = 0; i < 6; i++) cr(116 + i * 11, wy + 6, 8, 3, '#1a1c2c');
  cr(116, wy + 13, 64, 2, '#d64545');
  // Floor + paper stacks
  cr(0, floorY, AW, SH - floorY, '#4a3a2e');
  for (let i = 0; i < AW; i += 16) cr(i, floorY, 1, SH - floorY, '#3e3026');
  for (const [x, n] of [[8, 5], [24, 3], [176, 6]]) for (let k = 0; k < n; k++) { cr(x, floorY + 8 - k * 4, 14, 4, k % 2 ? '#e8e2d0' : '#f7f4ea'); cr(x, floorY + 11 - k * 4, 14, 1, '#b8b0a0'); }
  // Boss behind the desk
  const deskY = floorY - 18, bossX = 113;
  cimg(makePerson(BOSS), bossX, deskY - 56, 3);
  cr(96, deskY, 88, 30, '#6b4226'); cr(96, deskY, 88, 4, '#8a5a36'); cr(100, deskY + 8, 80, 1, '#4a2e1a');
  cr(104, deskY - 6, 18, 6, '#f7f4ea'); cr(104, deskY - 3, 18, 1, '#b8b0a0');   // papers on the desk
  cr(160, deskY - 8, 10, 8, '#d64545'); cr(163, deskY - 11, 4, 3, '#2b2b35');   // mug + phone-ish
  // Rider: catches the empty satchel, puts it on, then each paper lands in it
  const bag = introBag(), hop = st.cheer ? Math.round(Math.abs(Math.sin(cs.stepT * 8)) * 3) : 0;
  const catching = bag.satchelK >= 0.55;   // hands up as it arrives
  cimg(riderPerson(curRider(), { satchel: bag.worn ? bag.fill : undefined, armsUp: !!st.cheer || catching }), 22, floorY - 72 - hop, 3);
  const handX = bossX + 4, handY = deskY - 16, bagX = 62, bagY = floorY - 16;   // boss's hand -> the satchel on the rider
  if (bag.satchelK >= 0) {   // the empty satchel, strap flapping
    const k = bag.satchelK, x = lerp(handX, 40, k), y = lerp(handY, floorY - 66, k) - Math.sin(k * Math.PI) * 22;
    cr(x - 1, y + 2, 16, 11, PAL.k); cr(x, y + 3, 14, 9, PAL.y); cr(x, y + 3, 14, 3, PAL.Y);   // empty satchel, flap closed
    const flap = Math.round(Math.sin(cs.t * 20) * 2);
    cr(x + 1, y - 3 + flap, 2, 6, PAL.Y); cr(x + 11, y - 3 - flap, 2, 6, PAL.Y); cr(x + 2, y - 4, 10, 2, PAL.Y);   // strap
  }
  for (const k of bag.flying) {   // rolled papers in quick arcs, spinning
    const x = lerp(handX, bagX, k), y = lerp(handY, bagY, k) - Math.sin(k * Math.PI) * 26;
    const ps = paperSprite();   // the equipped paper style
    if (equippedPaper() === 'glow') cimg(SPR.paperHalo, x - 13, y - 9 + 2, 2);
    cimg(ps, x - ps.width, y - ps.height + 3, 2);
  }
  if (bag.fill > 0 && bag.flying.length < SATCHEL.papers && cs.step === cs.script.steps.findIndex((x) => x.papers)) {   // little puff on each landing
    const since = cs.stepT - SATCHEL.first - (bag.fill - 1) * SATCHEL.gap - SATCHEL.paperFlight;
    if (since < 0.15) for (let i = 0; i < 3; i++) cr(bagX - 4 + i * 4, bagY - 6 - since * 30, 1, 1, '#e8e2d0');
  }
}

function sceneStage(t, st, AW, SH) {
  if (st.parade) { sceneParade(t, st, AW, SH); return; }
  // Dusk sky + downtown
  const bands = ['#2b3a67', '#3e4f86', '#6a5f9e', '#c0749a', '#f0a070'];
  const skyH = Math.round(SH * 0.62);
  for (let i = 0; i < bands.length; i++) cr(0, Math.round(i * skyH / bands.length), AW, Math.ceil(skyH / bands.length), bands[i]);
  drawSkyline(AW, skyH, ['#2a2f45', '#353a55', '#232838']);
  cr(0, skyH, AW, SH - skyH, '#3a3f4e');
  // Stage with bunting
  const stageY = Math.round(SH * 0.72);
  cr(14, stageY, AW - 28, 14, '#8a5a36'); cr(14, stageY, AW - 28, 3, '#b07a4a');
  cr(14, stageY + 14, AW - 28, SH - stageY, '#5a3a24');
  for (let x = 20; x < AW - 20; x += 10) { cr(x, stageY + 4, 6, 3, ['#d64545', '#f7f4ea', '#3a7bd5'][(x / 10) % 3 | 0]); cr(x + 2, stageY + 7, 2, 2, ['#d64545', '#f7f4ea', '#3a7bd5'][(x / 10) % 3 | 0]); }
  // Banner poles + streamer
  const top = Math.max(6, stageY - 112);
  cr(10, top, 3, stageY - top, '#2b2b35'); cr(AW - 13, top, 3, stageY - top, '#2b2b35');
  cr(13, top + 4, AW - 26, 12, '#d64545'); cr(13, top + 4, AW - 26, 2, '#ff8a8a');
  for (let x = 22; x < AW - 22; x += 12) cr(x, top + 8, 6, 4, '#ffd23f');
  // Mayor and rider on stage
  const m = MEDALS.find((md) => md.id === st.medal);
  const pinK = st.pin ? clamp((cs.stepT - 0.2) / 0.6, 0, 1) : 1;
  const hop = st.cheer ? Math.round(Math.abs(Math.sin(cs.stepT * 8)) * 3) : 0;
  const rx = 34, mx = 112, py = stageY - 80;
  cimg(makePerson(MAYOR), mx, py, 3);
  cimg(riderPerson(curRider(), { medal: m && pinK >= 1 ? m.color : undefined, armsUp: !!(st.cheer || st.key) }), rx, py - hop, 3);
  if (m && pinK < 1) {   // medal travels from the mayor's hand to the rider
    const x = lerp(mx + 2, rx + 20, pinK), y = lerp(py + 50, py + 40, pinK) - Math.sin(pinK * Math.PI) * 14;
    cimg(makeMedal(m.color, false), x, y);
  }
  if (st.key) {   // key held up high, glinting
    const kx = rx, ky = py - 12 - hop + Math.round(Math.sin(cs.stepT * 4));
    cimg(SPR.key, kx, ky, 3);
    if (Math.floor(cs.t * 4) % 2) { cr(kx - 4, ky - 4, 2, 2, '#ffffff'); cr(kx + 50, ky + 12, 2, 2, '#ffffff'); }
  }
  // Crowd in front + confetti
  drawCrowdRow(t, AW, SH - 40, 1, true);
  drawCrowdRow(t, AW, SH - 22, 2, true);
  confetti(t, AW, SH, m && pinK >= 1 ? 70 : 24);
}

// Gold-week parade: the gameplay street seen from above, crowds both sides.
function sceneParade(t, st, AW, SH) {
  const scroll = (cs.t * 60) % 24;
  cr(0, 0, AW, SH, '#9a9a8e');                     // sidewalks
  cr(52, 0, AW - 104, SH, '#4a4f5a');              // street
  cr(50, 0, 2, SH, '#d8d4c4'); cr(AW - 52, 0, 2, SH, '#d8d4c4');
  for (let y = -24 + scroll; y < SH; y += 24) cr(AW / 2 - 1, y, 2, 12, '#ffd23f');
  for (let y = -40 + (cs.t * 60) % 40; y < SH; y += 40) { cr(0, y, 16, 34, '#b8613f'); cr(AW - 16, y, 16, 34, '#6a7a90'); cr(0, y + 34, 16, 6, '#7a4a28'); cr(AW - 16, y + 34, 16, 6, '#4a586b'); }
  for (let y = -16 + scroll * 0.66; y < SH; y += 16) {   // cheering fans along both curbs
    for (const [x, flip] of [[24, 0], [34, 1], [AW - 26, 0], [AW - 36, 1]]) {
      const i = Math.round(y / 16) + x, jump = Math.floor(t * 6 + i) % 2 ? 1 : 0;
      cimg(flip ? SPR.crowdG : SPR.crowdR, x - 4, y - jump);
    }
  }
  // Balloons drifting up
  for (let i = 0; i < 6; i++) {
    const y = SH - ((cs.t * 22 + hash(i, 8) * SH) % (SH + 20)), x = 60 + hash(i, 9) * (AW - 120) + Math.sin(cs.t + i) * 3;
    cr(x, y, 5, 6, CONFETTI[i]); cr(x + 2, y + 6, 1, 6, '#e8e8e8');
  }
  const pedal = Math.floor(cs.t * 5) % 2, ry = SH * 0.55 + Math.sin(cs.t * 2) * 2;
  const tr = equippedTrail();
  if (tr.colors) for (let i = 0; i < 22; i++) {   // the equipped trail streaming behind
    const age = ((cs.t * 3 + i * 0.37) % 1), px = AW / 2 + Math.sin(i * 2.1 + cs.t * 4) * (3 + age * 8);
    pix.globalAlpha = 1 - age;
    cr(px, ry + 44 + age * 40, tr.id === 'trail:smoke' ? 2 + age * 3 : 1, tr.id === 'trail:smoke' ? 2 + age * 3 : 1, tr.colors[i % tr.colors.length]);
  }
  pix.globalAlpha = 1;
  cimg(pedal ? SPR.riderB : SPR.riderA, AW / 2 - 12, ry, 2);
  confetti(t, AW, SH, 60);
}

function sceneParty(t, st, AW, SH) {
  cr(0, 0, AW, SH, '#141a33');
  for (let i = 0; i < 30; i++) cr(hash(i, 11) * AW, hash(i, 12) * SH * 0.6, 1, 1, Math.floor(t * 2 + i) % 3 ? '#ffffff' : '#7a86b8');
  const base = Math.round(SH * 0.74);
  drawSkyline(AW, base, ['#1e2440', '#262d4d', '#1a1f38']);
  cr(0, base, AW, SH - base, '#2a2f45');
  for (let k = 0; k < 4; k++) {   // fireworks
    const period = 1.6, ph = (cs.t + k * 0.45) % period, cycle = Math.floor((cs.t + k * 0.45) / period);
    const cx = 25 + hash(k, cycle) * (AW - 50), cy = 20 + hash(k + 9, cycle) * SH * 0.35;
    const col = CONFETTI[(k + cycle) % CONFETTI.length];
    if (ph < 0.4) { cr(cx, cy + (0.4 - ph) * 150, 1, 3, '#ffe9a8'); continue; }
    const r = (ph - 0.4) * 30, fade = ph > 1.2;
    for (let a = 0; a < 12; a++) cr(cx + Math.cos(a * 0.5236) * r, cy + Math.sin(a * 0.5236) * r + (ph - 0.4) * 6, fade ? 1 : 2, fade ? 1 : 2, col);
  }
  const hop = Math.round(Math.abs(Math.sin(cs.t * 7)) * 6);
  cimg(riderPerson(curRider(), { armsUp: true, medal: progress.medals.gold ? '#ffd23f' : undefined }), AW / 2 - 27, base - 78 - hop, 3);
  confetti(t, AW, SH, 40);
}

function renderCutscene(now) {
  const t = now / 1000, ps = CONFIG.pixelSize;
  const AW = view.W / ps, SH = Math.round((view.H - DIALOG_H) / ps), AH = view.H / ps;
  const st = cs.script.steps[cs.step];
  pix.fillStyle = '#10141f';
  pix.fillRect(0, 0, buf.width, buf.height);
  ({ office: sceneOffice, stage: sceneStage, party: sceneParty })[cs.script.scene](t, st, AW, SH);
  cr(0, SH, AW, AH - SH, '#10141f');

  ctx.setTransform(1, 0, 0, 1, 0, 0);   // canvas is already logical size: no scaling here
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(buf, PAD, PAD, view.W / ps, view.H / ps, 0, 0, view.W, view.H);

  // Dialogue box
  const bx0 = 10, by0 = view.H - DIALOG_H + 6, bw = view.W - 20, bh = DIALOG_H - 18;
  ctx.fillStyle = PAL.k; ctx.fillRect(bx0 - 4, by0 - 4, bw + 8, bh + 8);
  ctx.fillStyle = '#f6f3ea'; ctx.fillRect(bx0, by0, bw, bh);
  ctx.fillStyle = '#2a3346'; ctx.fillRect(bx0 + 4, by0 + 4, bw - 8, bh - 8);
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  let ty = by0 + 16;
  if (st.who) {
    ctx.font = `10px ${FONT}`;
    textShadowed(st.who, bx0 + 16, ty, COLORS.perfect);
    ty += 22;
  }
  ctx.font = `11px ${FONT}`;
  const shown = st.text.slice(0, Math.floor(cs.typed));
  for (const line of wrapText(st.text, bw - 32).map((l, i, all) => {   // wrap the full text so words don't jump lines while typing
    const start = all.slice(0, i).reduce((n, x) => n + x.length + 1, 0);
    return shown.slice(start, start + l.length);
  })) { textShadowed(line, bx0 + 16, ty, '#ffffff'); ty += 20; }
  if (cs.typed >= st.text.length && Math.floor(t * 2.5) % 2) {
    ctx.fillStyle = COLORS.perfect;
    const ax = bx0 + bw - 24, ay = by0 + bh - 20;
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(ax + 10, ay); ctx.lineTo(ax + 5, ay + 6); ctx.fill();
  }
  ctx.font = `7px ${FONT}`;
  ctx.fillStyle = 'rgba(255,255,255,0.45)';
  ctx.fillText(`${cs.step + 1}/${cs.script.steps.length}`, bx0 + 16, by0 + bh - 16);

  // Skip button
  const r = skipRect();
  ctx.fillStyle = PAL.k; ctx.fillRect(r.x, r.y, r.w, r.h);
  ctx.fillStyle = '#2a3346'; ctx.fillRect(r.x + 3, r.y + 3, r.w - 6, r.h - 6);
  ctx.font = `9px ${FONT}`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.fillText('SKIP ▸', r.x + r.w / 2, r.y + r.h / 2 + 1);
}
function wrapText(text, maxW) {
  const lines = [];
  let cur = '';
  for (const w of text.split(' ')) {
    const next = cur ? cur + ' ' + w : w;
    if (cur && ctx.measureText(next).width > maxW) { lines.push(cur); cur = w; } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}

// --- Rider select + Medals screens (HTML panels) ---
const selUI = {
  panel: document.getElementById('screen-rider'),
  grid: document.getElementById('rider-grid'),
  preview: document.getElementById('rider-preview'),
  name: document.getElementById('rider-name'),
  story: document.getElementById('rider-story'),
  skillIcon: document.getElementById('skill-icon'),
  skillName: document.getElementById('skill-name'),
  skillDesc: document.getElementById('skill-desc'),
  pop: document.getElementById('unlock-pop'),
  go: document.getElementById('rider-go'),
  back: document.getElementById('rider-back'),
  medals: document.getElementById('screen-medals'),
  medalRow: document.getElementById('medal-row'),
  medBest: document.getElementById('med-best'),
  medFar: document.getElementById('med-far'),
  rewatch: document.getElementById('rewatch'),
  medBack: document.getElementById('medals-back'),
  riderBtn: document.getElementById('rider-btn'),
  medalsBtn: document.getElementById('medals-btn'),
  titleFace: document.getElementById('title-face'),
};
let selPick = curRider(), selThen = null;
function canvasInto(el, c, cls) {
  el.innerHTML = '';
  c.className = cls || '';
  el.appendChild(c);
}
function cloneCanvas(src) { const c = makeCanvas(src.width, src.height); c.getContext('2d').drawImage(src, 0, 0); return c; }
function silhouette(src) {
  const c = cloneCanvas(src), g = c.getContext('2d');
  g.globalCompositeOperation = 'source-in';
  g.fillStyle = '#0d1018';
  g.fillRect(0, 0, c.width, c.height);
  return c;
}
function skillIcon(id) { const c = cloneCanvas(SPR['skill_' + id]); c.className = 'px'; return c; }
function updateRiderPreview() {
  const r = selPick, open = isUnlocked(r), sk = SKILLS[r.skill];
  selUI.name.textContent = open ? r.name : 'LOCKED';
  selUI.story.textContent = open ? r.story : `Unlock: ${UNLOCKS[r.unlock].text}`;
  selUI.story.classList.toggle('lock', !open);
  canvasInto(selUI.skillIcon, skillIcon(r.skill), 'px');
  selUI.skillName.textContent = sk.name;
  selUI.skillDesc.textContent = sk.desc();
  const fig = riderPerson(r, { bag: true }), top = riderTopSprite(r, 0);
  canvasInto(selUI.preview, open ? cloneCanvas(fig) : silhouette(fig), 'px big');
  const bike = open ? top : silhouette(top);
  bike.className = 'px bike';
  selUI.preview.appendChild(bike);
  selUI.go.disabled = !open;
  selUI.go.textContent = open ? (selThen ? 'RIDE!' : 'CHOOSE') : 'LOCKED';
  selUI.grid.querySelectorAll('button').forEach((b) => b.classList.toggle('sel', b.dataset.id === r.id));
}
function buildRiderGrid() {
  selUI.grid.innerHTML = '';
  for (const r of RIDERS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.id = r.id;
    const open = isUnlocked(r);
    const pc = open ? makePortrait(r, '#1a1c2c') : silhouette(makePortrait(r, 'rgba(0,0,0,0)'));
    if (!open) { const g = pc.getContext('2d'); g.globalCompositeOperation = 'destination-over'; g.fillStyle = '#3a4150'; g.fillRect(0, 0, 18, 18); }
    pc.className = 'px';
    b.appendChild(pc);
    if (open) { const ic = skillIcon(r.skill); ic.classList.add('tile-skill'); b.appendChild(ic); }
    b.classList.toggle('locked', !open);
    const s = document.createElement('span');
    s.textContent = open ? r.name : `🔒${UNLOCKS[r.unlock].short}`;
    b.appendChild(s);
    b.addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); selPick = r; updateRiderPreview(); });
    selUI.grid.appendChild(b);
  }
}
buildRiderGrid();
function updateTitleRider() {
  const pc = makePortrait(curRider(), '#2a3346');
  pc.className = 'px';
  canvasInto(selUI.titleFace, pc, 'px');
}
updateTitleRider();
function showRiderSelect(then) {
  game.state = 'menu';
  selThen = then || null;
  selPick = curRider();
  selUI.back.classList.toggle('hidden', !!then && !rider);
  buildRiderGrid();
  updateRiderPreview();
  showPanel(selUI.panel);
}
selUI.go.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!isUnlocked(selPick)) return;
  sfx.click();
  rider = selPick;
  storage.set(RIDER_KEY, rider.id);
  applyRider();
  updateTitleRider();
  const then = selThen;
  selThen = null;
  if (then) then(); else showTitle();
});
selUI.back.addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); showTitle(); });

function showMedals() {
  game.state = 'menu';
  selUI.medalRow.innerHTML = '';
  for (const m of MEDALS) {
    const got = !!progress.medals[m.id];
    const d = document.createElement('div');
    d.className = 'medal' + (got ? '' : ' locked');
    const c = makeMedal(m.color, !got);
    c.className = 'px';
    d.appendChild(c);
    const s = document.createElement('span');
    s.textContent = got ? m.name : `WEEK ${m.week}`;
    d.appendChild(s);
    selUI.medalRow.appendChild(d);
  }
  if (progress.medals.silver) {
    const d = document.createElement('div');
    d.className = 'medal key';
    const c = cloneCanvas(SPR.key);
    c.className = 'px';
    d.appendChild(c);
    const s = document.createElement('span');
    s.textContent = 'KEY TO THE CITY';
    d.appendChild(s);
    selUI.medalRow.appendChild(d);
  }
  selUI.medBest.textContent = best;
  const f = progress.furthest, fd = DAY_NAMES[f % DAY_NAMES.length];
  selUI.medFar.textContent = `W${Math.floor(f / DAY_NAMES.length) + 1} ${fd.slice(0, 3)}`;
  selUI.rewatch.innerHTML = '';
  const list = ['intro', 'week1', 'week2', 'week3'];
  if (progress.weeksDone >= 4) list.push('week' + progress.weeksDone);
  for (const id of list) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'aud-btn';
    const open = !!progress.seen[id];
    b.disabled = !open;
    b.textContent = open ? `▶ ${CUTSCENE_TITLES[id] || 'WEEK ' + id.slice(4)}` : '🔒 ???';
    b.addEventListener('click', (e) => { e.stopPropagation(); if (!open) return; sfx.click(); playCutscene(id, showMedals); });
    selUI.rewatch.appendChild(b);
  }
  showPanel(selUI.medals);
}
selUI.medBack.addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); showTitle(); });
selUI.riderBtn.addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); showRiderSelect(null); });
selUI.medalsBtn.addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); showMedals(); });

// "New rider!" pop-up: one at a time, never over a cutscene.
const pop = { until: 0 };
function pumpUnlocks() {
  const now = performance.now();
  if (pop.until && now < pop.until) return;
  if (pop.until) { selUI.pop.classList.add('hidden'); pop.until = 0; }
  if (!unlockQueue.length || game.state === 'cutscene') return;
  const r = unlockQueue.shift();
  selUI.pop.innerHTML = '';
  if (r.ach) {
    const ic = cloneCanvas(SPR[r.ach.daily ? 'achDaily' : 'trophy' + r.ach.tier]);
    ic.className = 'px';
    selUI.pop.appendChild(ic);
    const t = document.createElement('div');
    t.innerHTML = `<b>${r.ach.daily ? 'DAILY CHALLENGE!' : 'ACHIEVEMENT!'}</b><span>${r.ach.name}</span>${r.ach.text ? `<span class="pop-text">${r.ach.text}</span>` : ''}<span class="pop-coins"><i class="coin-ico"></i>+${r.ach.coins.toLocaleString('en-US')}</span>`;
    selUI.pop.appendChild(t);
    selUI.pop.classList.remove('hidden');
    pop.until = now + CONFIG.unlockPopTime * 1000;
    sfx.clear();
    return;
  }
  const pc = r.bikeModel ? cloneCanvas(makeBikeIcon(equippedBike(), r.bikeModel.id)) : makePortrait(r, '#1a1c2c');
  pc.className = 'px' + (r.bikeModel ? ' bikepop' : '');
  selUI.pop.appendChild(pc);
  const t = document.createElement('div');
  t.innerHTML = r.bikeModel ? `<b>NEW BIKE!</b><span>${r.bikeModel.name} · in the Garage</span>` : `<b>NEW RIDER!</b><span>${r.name} · ${SKILLS[r.skill].name}</span>`;
  selUI.pop.appendChild(t);
  selUI.pop.classList.remove('hidden');
  pop.until = now + CONFIG.unlockPopTime * 1000;
  sfx.clear();
  if (game.state === 'menu' && !selUI.panel.classList.contains('hidden')) { buildRiderGrid(); updateRiderPreview(); }
}

// --- Achievements ---
// Lifetime: tiers of totals kept forever. Daily: 3 challenges picked by the date
// (same for everyone that day), reset at midnight. Rewards are paid in coins the
// moment one is done, with a pop-up.
const ACH_KEY = 'routeRush.achievements';
const ACH_TIER_COINS = [100, 500, 2000, 5000];   // tier 1..4 reward
const ACH_LIFE = [   // max: the best single value counts (not a running total)
  { id: 'deliveries', name: 'PAPER CARRIER', text: (n) => `Deliver ${fmtN(n)} papers`, tiers: [50, 500, 2500, 10000] },
  { id: 'mailboxes', name: 'MAILBOX MASTER', text: (n) => `Hit ${fmtN(n)} mailboxes`, tiers: [25, 250, 1000, 5000] },
  { id: 'perfect', name: 'PERFECTIONIST', text: (n) => `Get ${fmtN(n)} Perfect Day${n === 1 ? '' : 's'}`, tiers: [1, 10, 50, 200] },
  { id: 'days', name: 'ROAD WARRIOR', text: (n) => `Finish ${fmtN(n)} days`, tiers: [7, 50, 200, 500] },
  { id: 'weeks', name: 'MARATHON', text: (n) => `Finish week ${n}`, tiers: [1, 5, 10, 25], max: true },
  { id: 'score', name: 'HIGH SCORER', text: (n) => `Score ${fmtN(n)} in one run`, tiers: [25000, 100000, 250000, 1000000], max: true },
  { id: 'streak', name: 'ON A ROLL', text: (n) => `${n} deliveries in a row`, tiers: [10, 25, 50, 100], max: true },
  { id: 'windows', name: 'WINDOW SMASHER', text: (n) => `Break ${fmtN(n)} non-subscriber windows`, tiers: [10, 100, 500] },
  { id: 'jumps', name: 'FREQUENT FLYER', text: (n) => `Jump ${fmtN(n)} ramps`, tiers: [10, 100, 500] },
  { id: 'targets', name: 'SHARPSHOOTER', text: (n) => `Hit ${fmtN(n)} bonus targets`, tiers: [25, 250, 1000] },
  { id: 'powerups', name: 'POWERED UP', text: (n) => `Grab ${fmtN(n)} power-ups`, tiers: [10, 100, 500] },
  { id: 'coins', name: 'MONEY BAGS', text: (n) => `Earn ${fmtN(n)} coins on the route`, tiers: [1000, 10000, 100000] },
  { id: 'spins', name: 'SPIN DOCTOR', text: (n) => `Use the Daily Spin ${n} times`, tiers: [7, 30, 100] },
];
const ACH_DAILY = [
  { id: 'deliver', stat: 'deliveries', n: 40, text: 'Deliver 40 papers', coins: 150 },
  { id: 'mail', stat: 'mailboxes', n: 12, text: 'Hit 12 mailboxes', coins: 200 },
  { id: 'perfect', stat: 'perfect', n: 1, text: 'Get a Perfect Day', coins: 250 },
  { id: 'windows', stat: 'windows', n: 5, text: 'Break 5 non-subscriber windows', coins: 150 },
  { id: 'jumps', stat: 'jumps', n: 6, text: 'Jump 6 ramps', coins: 150 },
  { id: 'power', stat: 'powerups', n: 4, text: 'Grab 4 power-ups', coins: 150 },
  { id: 'days', stat: 'days', n: 3, text: 'Finish 3 days', coins: 200 },
  { id: 'reach', stat: 'reach', n: 4, max: true, text: 'Finish 4 days in one run', coins: 250 },
  { id: 'score', stat: 'score', n: 20000, max: true, text: 'Score 20,000 in one run', coins: 250 },
  { id: 'streak', stat: 'streak', n: 15, max: true, text: '15 deliveries in a row', coins: 200 },
  { id: 'targets', stat: 'targets', n: 10, text: 'Hit 10 bonus targets', coins: 150 },
  { id: 'clear', stat: 'bonusClear', n: 1, text: 'Clear a bonus course', coins: 200 },
];
const ACH_DAILY_ALL = 300;   // bonus for finishing all three
function fmtN(n) { return n.toLocaleString('en-US'); }

// Trophy icons: tier 0 (not yet) to 4, plus the daily star.
const TROPHY_ART = ['kkkkkkkkk', 'kaYaaaaak', 'kaYaaaaak', '.kaaaaak.', '..kaaak..', '...kak...', '...kak...', '..kkkkk..', '.kaaaaak.', '.kkkkkkk.'];
[['#4a4f5a', '#6a707c'], ['#c97a3a', '#e8a86a'], ['#c0c6d0', '#ffffff'], ['#ffd23f', '#fff2a8'], ['#7fd0e8', '#ffffff']]
  .forEach(([a, Y], i) => { SPR['trophy' + i] = spriteFromArt(TROPHY_ART, { k: PAL.k, a, Y }); });
SPR.achDaily = spriteFromArt(['....k....', '...kak...', 'kkkkaakkk', 'kaaaaYaak', '.kaaaaak.', '..kaaak..', '.kaakaak.', '.kak.kak.', '.kk...kk.'], { k: PAL.k, a: '#2ec4b6', Y: '#bff4ff' });

const ach = (() => {
  let a = null;
  try { a = JSON.parse(storage.get(ACH_KEY, 'null')); } catch (e) { a = null; }
  a = a && typeof a === 'object' ? a : {};
  return { life: a.life || {}, done: a.done || {}, day: a.day || null };
})();
let achSaveTimer = 0;
function achSave() { clearTimeout(achSaveTimer); achSaveTimer = 0; storage.set(ACH_KEY, JSON.stringify(ach)); }
function achSaveSoon() { if (!achSaveTimer) achSaveTimer = setTimeout(achSave, 2000); }

// Today's three challenges: the same picks all day, from a seed made of the date.
function achToday() {
  const d = today();
  if (!ach.day || ach.day.date !== d) {
    let h = 2166136261;
    for (const ch of d) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    const rng = () => ((h = Math.imul(h ^ (h >>> 15), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909)) >>> 0) / 4294967296;
    const pool = ACH_DAILY.map((c) => c.id), ids = [];
    while (ids.length < 3) ids.push(pool.splice(Math.floor(rng() * pool.length), 1)[0]);
    ach.day = { date: d, ids, prog: {}, done: {}, all: false, seen: false };
    achSaveSoon();
  }
  return ach.day;
}
function achDailyList() { const d = achToday(); return d.ids.map((id) => ACH_DAILY.find((c) => c.id === id)).filter(Boolean); }

function achAdd(stat, n = 1) {
  ach.life[stat] = (ach.life[stat] || 0) + n;
  const d = achToday();
  d.prog[stat] = (d.prog[stat] || 0) + n;
  achCheck();
}
function achBest(stat, v) {
  if (v > (ach.life[stat] || 0)) ach.life[stat] = v;
  const d = achToday();
  if (v > (d.prog['best:' + stat] || 0)) d.prog['best:' + stat] = v;
  achCheck();
}
function achDailyProgress(c) { return achToday().prog[(c.max ? 'best:' : '') + c.stat] || 0; }
function achTier(f) { return ach.done[f.id] || 0; }   // tiers finished

function achCheck(silent) {
  let paid = false;
  const giveCoins = (n) => { wallet += n; saveWallet(); if (!silent) updateWalletUI(); };
  for (const f of ACH_LIFE) {
    while (achTier(f) < f.tiers.length && (ach.life[f.id] || 0) >= f.tiers[achTier(f)]) {
      const tier = achTier(f) + 1, coins = ACH_TIER_COINS[tier - 1];
      ach.done[f.id] = tier;
      giveCoins(coins);
      paid = true;
      if (!silent) unlockQueue.push({ ach: { name: `${f.name} ${'I'.repeat(tier).replace('IIII', 'IV')}`, text: f.text(f.tiers[tier - 1]), coins, tier } });
    }
  }
  const d = achToday();
  for (const c of achDailyList()) {
    if (d.done[c.id] || achDailyProgress(c) < c.n) continue;
    d.done[c.id] = 1;
    giveCoins(c.coins);
    paid = true;
    if (!silent) unlockQueue.push({ ach: { name: c.text, coins: c.coins, daily: true } });
  }
  if (!d.all && d.ids.every((id) => d.done[id])) {
    d.all = true;
    giveCoins(ACH_DAILY_ALL);
    paid = true;
    if (!silent) unlockQueue.push({ ach: { name: 'All three done today!', coins: ACH_DAILY_ALL, daily: true } });
  }
  if (paid) achSave(); else achSaveSoon();
}
// Progress from before achievements existed counts (paid out quietly).
ach.life.mailboxes = Math.max(ach.life.mailboxes || 0, progress.mailboxes || 0);
ach.life.perfect = Math.max(ach.life.perfect || 0, progress.perfectDays || 0);
ach.life.weeks = Math.max(ach.life.weeks || 0, progress.weeksDone || 0);
ach.life.score = Math.max(ach.life.score || 0, best || 0);
achCheck(true);

// --- Achievements screen ---
let achTab = 'daily';
function showAchievements() {
  game.state = 'menu';
  achToday().seen = true;
  achSave();
  achDot();
  renderAchievements();
  showPanel(document.getElementById('screen-ach'));
}
function achDot() { document.getElementById('ach-dot').classList.toggle('hidden', achToday().seen); }
function achRow(icon, title, text, have, need, prize, done) {
  const row = document.createElement('div');
  row.className = 'ach-item' + (done ? ' done' : '');
  const ic = cloneCanvas(icon);
  ic.className = 'px';
  row.appendChild(ic);
  const info = document.createElement('div');
  info.className = 'ach-info';
  info.innerHTML = `<b>${title}</b><span>${text}</span>` + (done ? '' : `<div class="bar"><i style="width:${Math.round(Math.min(have / need, 1) * 100)}%"></i></div><em>${fmtN(Math.min(have, need))} / ${fmtN(need)}</em>`);
  row.appendChild(info);
  const pz = document.createElement('div');
  pz.className = 'ach-prize';
  pz.innerHTML = done ? '✓ DONE' : `<span class="coin-ico"></span>+${fmtN(prize)}`;
  row.appendChild(pz);
  return row;
}
function renderAchievements() {
  document.querySelectorAll('#ach-tabs button').forEach((b) => b.classList.toggle('sel', b.dataset.tab === achTab));
  const list = document.getElementById('ach-list'), sub = document.getElementById('ach-sub');
  list.innerHTML = '';
  if (achTab === 'daily') {
    const d = achToday(), now = new Date(), mid = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const mins = Math.max(1, Math.round((mid - now) / 60000));
    sub.textContent = `New challenges in ${Math.floor(mins / 60)}h ${mins % 60}m. Finish all three for +${ACH_DAILY_ALL} more.`;
    for (const c of achDailyList()) list.appendChild(achRow(SPR.achDaily, 'DAILY', c.text, achDailyProgress(c), c.n, c.coins, !!d.done[c.id]));
    list.appendChild(achRow(SPR.trophy3, 'ALL THREE', 'Finish all of today\'s challenges', d.ids.filter((id) => d.done[id]).length, 3, ACH_DAILY_ALL, d.all));
    return;
  }
  const total = ACH_LIFE.reduce((n, f) => n + f.tiers.length, 0), got = ACH_LIFE.reduce((n, f) => n + achTier(f), 0);
  sub.textContent = `${got} / ${total} unlocked. Every level pays more coins.`;
  for (const f of ACH_LIFE) {
    const tier = achTier(f), maxed = tier >= f.tiers.length, need = f.tiers[Math.min(tier, f.tiers.length - 1)];
    const stars = '★'.repeat(tier) + '☆'.repeat(f.tiers.length - tier);
    list.appendChild(achRow(SPR['trophy' + Math.min(tier, 4)], `${f.name} <small>${stars}</small>`, maxed ? `${f.text(need)}: every level done!` : f.text(need), ach.life[f.id] || 0, need, ACH_TIER_COINS[Math.min(tier, 3)], maxed));
  }
}

// HUD: the rider's skill icon (top right). Second Wind dims once it's used today.
function drawSkillHUD(top) {
  const r = curRider(), img = SPR['skill_' + r.skill], sz = img.width * 2;
  const x = view.W - 12 - sz, y = top + 64;   // below the pause button
  ctx.fillStyle = 'rgba(10,12,22,0.55)';
  ctx.fillRect(x - 4, y - 4, sz + 8, sz + 8);
  ctx.globalAlpha = r.skill === 'secondWind' && game.secondWind <= 0 ? 0.25 : 1;
  ctx.drawImage(img, x, y, sz, sz);
  ctx.globalAlpha = 1;
  const bi = makeBikeIcon(equippedBike(), bikeModel()), bw = 30, bh = 19, bx0 = x - 12 - bw;   // bike model (perk)
  ctx.fillStyle = 'rgba(10,12,22,0.55)';
  ctx.fillRect(bx0 - 4, y - 4, bw + 8, sz + 8);
  ctx.drawImage(bi, bx0, y + (sz - bh) / 2, bw, bh);
}

// Start from the title: pick a rider the first time, then the intro, then ride.
function requestRun() {
  if (!rider) { showRiderSelect(requestRun); return; }
  const go = () => (needsTutorial() ? startTutorial() : startGame());   // very first run: the guided ride first
  if (!progress.seen.intro) { playCutscene('intro', go); return; }
  go();
}


// ---------------------------------------------------------------------
// 9f. PERFORMANCE: frame meter, automatic low quality, Graphics setting
// ---------------------------------------------------------------------
const GFX_KEY = 'routeRush.graphics';
const GFX_LABEL = { auto: '🖥 AUTO', high: '🖥 HIGH', low: '🖥 LOW' };
gfx.setting = ['auto', 'high', 'low'].includes(storage.get(GFX_KEY, 'auto')) ? storage.get(GFX_KEY, 'auto') : 'auto';
gfx.level = gfx.setting === 'low' ? 'low' : 'high';
const perf = { fps: 60, upd: 0, ren: 0, label: '', nextLabel: 0 };
function perfMeter(real, upd, ren) {
  if (real > 0 && real < 1) {
    perf.fps += (1 / real - perf.fps) * 0.1;
    if (game.state === 'playing') { game.fpsSum += 1 / real; game.fpsN++; }   // run average (feedback report)
  }
  perf.upd += (upd - perf.upd) * 0.1;
  perf.ren += (ren - perf.ren) * 0.1;
  // AUTO: if riding stays under autoLowFps for autoLowAfter seconds, drop to low quality (once).
  if (gfx.setting === 'auto' && gfx.level === 'high' && game.state === 'playing' && real < 0.5) {
    gfx.slowFor = perf.fps < CONFIG.autoLowFps ? gfx.slowFor + real : 0;
    if (gfx.slowFor > CONFIG.autoLowAfter) setGfxLevel('low', true);
  }
}
function setGfxLevel(level, auto) {
  gfx.level = level;
  gfx.slowFor = 0;
  if (level === 'low') { game.particles.length = 0; if (game.trailFx) game.trailFx.length = 0; }
  if (auto && !gfx.toastShown) { gfx.toastShown = true; showToast('Performance mode on'); }
}
function showToast(text) {
  let el = document.getElementById('perf-toast');
  if (!el) { el = document.createElement('div'); el.id = 'perf-toast'; el.className = 'perf-toast'; document.body.appendChild(el); }
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => el.classList.remove('show'), 2600);
}
function updateGfxUI() { document.querySelectorAll('.set-gfx').forEach((b) => { b.textContent = GFX_LABEL[gfx.setting]; }); }
document.querySelectorAll('.set-gfx').forEach((b) => b.addEventListener('click', (e) => {
  e.stopPropagation();
  sfx.click();
  gfx.setting = { auto: 'high', high: 'low', low: 'auto' }[gfx.setting];
  storage.set(GFX_KEY, gfx.setting);
  setGfxLevel(gfx.setting === 'low' ? 'low' : 'high', false);
  updateGfxUI();
}));
updateGfxUI();
// "HOLD STEADY" card + fill bar while tilt calibrates.
function drawTiltCalibration() {
  const c = tilt.cal;
  if (!c || game.state !== 'playing') return;
  const bw = 220, bh = 66, x0 = Math.round((view.W - bw) / 2), y0 = Math.round(view.H * 0.36);
  ctx.save();
  ctx.fillStyle = PAL.k; ctx.fillRect(x0 - 4, y0 - 4, bw + 8, bh + 8);
  ctx.fillStyle = '#f6f3ea'; ctx.fillRect(x0, y0, bw, bh);
  ctx.fillStyle = '#2a3346'; ctx.fillRect(x0 + 4, y0 + 4, bw - 8, bh - 8);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.font = `12px ${FONT}`;
  textShadowed('HOLD STEADY', view.W / 2, y0 + 12, '#ffffff');
  const fill = clamp(c.held / CONFIG.tiltCalTime, 0, 1);
  ctx.fillStyle = PAL.k; ctx.fillRect(x0 + 20, y0 + 32, bw - 40, 8);
  ctx.fillStyle = COLORS.good; ctx.fillRect(x0 + 21, y0 + 33, Math.round((bw - 42) * fill), 6);
  ctx.font = `7px ${FONT}`;
  textShadowed('TAP TO SKIP', view.W / 2, y0 + 48, '#9aa3b5');
  ctx.restore();
}

// Debug overlay readout (refreshed 4x a second so the text cache stays small).
function perfLabel() {
  const now = performance.now();
  if (now > perf.nextLabel) {
    perf.nextLabel = now + 250;
    perf.label = `FPS ${Math.round(perf.fps)}  UPD ${perf.upd.toFixed(1)}ms  REN ${perf.ren.toFixed(1)}ms  ${gfx.level.toUpperCase()}`;
    const sg = (v, d) => (v >= 0 ? '+' : '') + v.toFixed(d);
    perf.tiltLabel = tilt.enabled ? `TILT ${sg(tilt.raw, 1)}°  LEVEL ${sg(tilt.base, 1)}°  STEER ${sg(tilt.steer, 2)}${tilt.src === 'motion' ? '  ACC' : ''}` : '';
  }
  return perf.label;
}

// ---------------------------------------------------------------------
// 9g. FIRST-TIME TUTORIAL + PLAYTEST FEEDBACK
// The tutorial is a scripted ~20 s ride on a quiet Waldo street (no
// obstacles, slowed down). The ride stops beside each house and waits for
// the player to do the step. Feedback opens the player's email app with
// their answers and run details filled in (no backend needed yet).
// ---------------------------------------------------------------------
const TUT_STEPS = ['steer', 'left', 'right', 'mailbox', 'window', 'ready'];
const tutUI = { skip: document.getElementById('tut-skip') };
function needsTutorial() { return !progress.tutorialDone && !progress.furthest && !best; }
function startTutorial() {
  if (audio.settings.music !== 'off') startMusic();   // still inside the tap that got us here
  if (isTouchDevice && tilt.needsPermission && !tilt.listening && !tilt.denied && window.isSecureContext) requestTilt();   // iPhone: ask for motion now, the first step is tilting
  resetGame();
  game.day = 0; game.week = 1;
  setupDay();
  // Replace the day's layout with the scripted street.
  Object.assign(game, { houses: [], decor: [], obstacles: [], ramps: [], targets: [], tracks: [], lines: [], driveways: [], pavedLots: [], lights: [], powerups: [], banners: [] });
  game.stats.subs = 0;
  const rng = mulberry32(4242);
  const mk = (side, z, sub) => {
    const len = 140, tpl = { side, len, sub, newSub: false, seed: (Math.abs(z) * 7919 + (side > 0 ? 31 : 0)) | 0, props: [] };
    const h = makeHouse(tpl, side, z, len, mulberry32(tpl.seed), false);
    game.houses.push(h);
    if (sub) game.stats.subs++;
    return h;
  };
  const H = {
    left: mk(-1, 320, true), mail: mk(-1, 880, true), right: mk(1, 600, true), win: mk(1, 1160, false),
  };
  for (const [side, z] of [[-1, 40], [-1, 600], [-1, 1160], [-1, 1440], [1, 180], [1, 880], [1, 1440]]) mk(side, z, false);
  setPropertyBounds();
  for (const side of [-1, 1]) {
    const zs = game.houses.filter((h) => h.side === side).map((h) => h.z).sort((a, b) => a - b);
    for (let i = 0; i < zs.length - 1; i++) decorateGap(side, zs[i] + 140, zs[i + 1], rng, HOUSE_STYLES[game.houses.find((h) => h.side === side && h.z === zs[i]).style]);
  }
  addTrees(-view.H, 20);
  game.routeEndZ = 1e9;
  game.bonus = { z0: 1e9, z1: 1e9, clean: true };
  game.nextObstacleZ = 1e9;
  clearScoringZones();
  for (const tile of groundTiles.values()) releaseCanvas(tile.c);
  groundTiles.clear();
  const w0 = hitZones(H.win).windows[1];   // the window past the porch: well clear of the mailbox
  game.tutorial = {
    step: 0, H, frozen: true, since: 0, threw: 0, minX: bike.x, maxX: bike.x, go: false,
    stops: [0, H.left.z + H.left.len / 2, H.right.z + H.right.len / 2, H.mail.mailZ, (w0[0] + w0[1]) / 2, null],
  };
  game.speed = 0;
  game.state = 'playing';
  hideOverlay();
  if (tilt.enabled) calibrateTilt();
  sfx.dayStart();
}
// Called from update() while the tutorial runs.
function tutorialUpdate(dt) {
  const T = game.tutorial, step = TUT_STEPS[T.step];
  const stopAt = T.stops[T.step];
  if (!T.frozen && stopAt !== null && game.dist >= stopAt) { game.dist = stopAt; game.speed = 0; T.frozen = true; T.since = 0; }
  if (!T.frozen) return;
  T.since += dt;
  const done = () => {
    T.step++; T.frozen = false; T.threw = 0; T.since = 0; T.minX = T.maxX = bike.x;
    if (TUT_STEPS[T.step] === 'ready') T.stops[T.step] = game.dist + 110;   // roll a little, then the last card
    sfx.blip(T.step, 0.12);
  };
  switch (step) {
    case 'steer':
      T.minX = Math.min(T.minX, bike.x); T.maxX = Math.max(T.maxX, bike.x);
      if (T.minX < 200 - 22 && T.maxX > 200 + 22 && T.since > 0.8) done();
      break;
    case 'left': if ((T.threw & 1) && !game.flying.length && T.since > 0.4) done(); break;
    case 'right': if ((T.threw & 2) && !game.flying.length && T.since > 0.4) done(); break;
    case 'mailbox': if (T.H.mail.delivered && !game.flying.length) done(); break;
    case 'window': if (T.H.win.windows.some(Boolean) && !game.flying.length) done(); break;
    case 'ready': if (T.go) finishTutorial(); break;
  }
}
function finishTutorial() {
  progress.tutorialDone = 1;
  saveProgress();
  game.tutorial = null;
  startGame();   // the real Monday run
}
function tutorialTap() {   // last card: a tap starts the run (returns true if it used the tap)
  const T = game.tutorial;
  if (!T || TUT_STEPS[T.step] !== 'ready' || !T.frozen) return false;
  T.go = true;
  return true;
}
tutUI.skip.addEventListener('click', (e) => { e.stopPropagation(); if (!game.tutorial) return; sfx.click(); finishTutorial(); });
document.querySelectorAll('.tut-replay').forEach((b) => b.addEventListener('click', (e) => {
  e.stopPropagation();
  sfx.click();
  if (!rider) rider = curRider();
  startTutorial();
}));

// 8-bit prompt card while the ride waits for the player.
function drawTutorial(t) {
  const T = game.tutorial;
  if (!T || !T.frozen || game.state !== 'playing' || tilt.cal) return;
  const step = TUT_STEPS[T.step], touch = isTouchDevice;
  const text = {
    steer: touch ? 'Tilt your phone to steer' : 'Drag with the mouse to steer',
    left: touch ? 'Tap the LEFT side to throw left' : 'Press A to throw left',
    right: touch ? 'Tap the RIGHT side to throw right' : 'Press D to throw right',
    mailbox: 'Hit the porch for points, hit the MAILBOX for big points!',
    window: 'Break windows on houses WITHOUT the marker for bonus points',
    ready: "Don't crash! Ready?",
  }[step];
  const sub = {
    steer: `${T.minX < 178 ? '✓' : '·'} left   ${T.maxX > 222 ? '✓' : '·'} right   ${touch ? (tiltActive() ? '' : '(or drag your finger)') : '(or use the arrow keys)'}`.trim(),
    left: 'Throw at the house with the marker',
    right: 'Throw at the house with the marker',
    mailbox: 'Throw now: you are right beside it',
    window: touch ? 'Tap the RIGHT side' : 'Press D',
    ready: Math.floor(t * 2.5) % 2 ? (touch ? 'TAP TO START' : 'TAP OR PRESS SPACE') : '',
  }[step];
  ctx.save();
  ctx.font = `11px ${FONT}`;
  const lines = wrapText(text, view.W - 72);
  const bw = view.W - 40, bh = 34 + lines.length * 18 + (sub !== undefined ? 18 : 0), x0 = 20, y0 = Math.round(view.H * 0.2);
  ctx.fillStyle = PAL.k; ctx.fillRect(x0 - 4, y0 - 4, bw + 8, bh + 8);
  ctx.fillStyle = '#f6f3ea'; ctx.fillRect(x0, y0, bw, bh);
  ctx.fillStyle = '#2a3346'; ctx.fillRect(x0 + 4, y0 + 4, bw - 8, bh - 8);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.font = `7px ${FONT}`;
  textShadowed(`TUTORIAL ${T.step + 1}/${TUT_STEPS.length}`, view.W / 2, y0 + 10, COLORS.perfect);
  ctx.font = `11px ${FONT}`;
  lines.forEach((ln, i) => textShadowed(ln, view.W / 2, y0 + 26 + i * 18, '#ffffff'));
  if (sub) { ctx.font = `8px ${FONT}`; textShadowed(sub, view.W / 2, y0 + 28 + lines.length * 18, COLORS.good); }
  // big blinking arrow on the side to tap
  if ((step === 'left' || step === 'right' || step === 'window') && Math.floor(t * 3) % 2) {
    const dir = step === 'left' ? -1 : 1, cx = view.W / 2 + dir * view.W * 0.3, cy = view.H * 0.62;
    ctx.fillStyle = PAL.k;
    ctx.beginPath(); ctx.moveTo(cx + dir * 22, cy); ctx.lineTo(cx - dir * 12, cy - 22); ctx.lineTo(cx - dir * 12, cy + 22); ctx.fill();
    ctx.fillStyle = COLORS.perfect;
    ctx.beginPath(); ctx.moveTo(cx + dir * 17, cy); ctx.lineTo(cx - dir * 9, cy - 16); ctx.lineTo(cx - dir * 9, cy + 16); ctx.fill();
  }
  ctx.restore();
}

// --- Playtest feedback ---
const FEEDBACK_EMAIL = 'jocjones02@gmail.com';
const fbUI = {
  panel: document.getElementById('screen-feedback'),
  stars: document.getElementById('fb-stars'),
  bad: document.getElementById('fb-bad'),
  good: document.getElementById('fb-good'),
  msg: document.getElementById('fb-msg'),
  back: null, rating: 0,
};
function setStars(n) {
  fbUI.rating = n;
  fbUI.stars.querySelectorAll('button').forEach((b, i) => b.classList.toggle('on', i < n));
}
function openFeedback() {
  fbUI.back = game.state === 'paused' ? ui.pause : ui.over;
  fbUI.msg.textContent = '';
  setStars(fbUI.rating);
  showPanel(fbUI.panel);
}
function feedbackReport() {
  const s = game.stats || {}, r = curRider(), m = MODELS.find((x) => x.id === bikeModel());
  const fps = game.fpsN ? Math.round(game.fpsSum / game.fpsN) : Math.round(perf.fps);
  const input = tiltActive() ? 'tilt' : isTouchDevice ? 'drag/touch' : 'keyboard';
  return [
    `Rating: ${fbUI.rating || '-'} / 5`,
    '',
    'What was confusing or annoying?',
    (fbUI.bad.value || '-').slice(0, 700),
    '',
    'What did you like?',
    (fbUI.good.value || '-').slice(0, 700),
    '',
    '--- attached automatically ---',
    `Date: ${new Date().toISOString()}`,
    `Device/browser: ${navigator.userAgent}`,
    `Screen: ${window.innerWidth}x${window.innerHeight} @${window.devicePixelRatio || 1}x (game canvas ${canvas.width}x${canvas.height})`,
    `Average FPS this run: ${fps}  (graphics ${gfx.setting}, now ${gfx.level})`,
    `Reached: week ${game.week}, ${DAY_NAMES[game.day] || '-'} (${theme().name})  score ${game.score}  best ${best}`,
    `Rider: ${r.name} (${SKILLS[r.skill].name})  Bike: ${m ? m.name : bikeModel()}, paint ${equippedBike().name}`,
    `Controls: ${input}; tilt ${tilt.enabled ? 'on' : 'off'}, sensitivity ${tilt.sens}`,
    `Sound: sfx ${audio.settings.sfx ? 'on' : 'off'}, music ${audio.settings.music}, volume ${Math.round(audio.settings.volume * 100)}%`,
    `Deliveries today: ${s.deliveries || 0}/${s.subs || 0}  coins ${wallet}`,
  ].join('\n');
}
fbUI.stars.querySelectorAll('button').forEach((b, i) => b.addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); setStars(i + 1); }));
document.querySelectorAll('.fb-open').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); openFeedback(); }));
document.getElementById('fb-back').addEventListener('click', (e) => { e.stopPropagation(); sfx.click(); showPanel(fbUI.back || ui.over); if (fbUI.back === ui.pause) showPauseView('main'); });
document.getElementById('fb-send').addEventListener('click', (e) => {
  e.stopPropagation();
  sfx.click();
  const subject = `Route Rush playtest feedback (${fbUI.rating || '-'}/5)`;
  window.location.href = `mailto:${FEEDBACK_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(feedbackReport())}`;
  fbUI.msg.textContent = 'Opening your email app... just hit send. Thanks!';
});


// ---------------------------------------------------------------------
// 10. LOOP
// ---------------------------------------------------------------------
let lastTime = performance.now();

function frame(now) {
  const real = Math.max(0, (now - lastTime) / 1000);
  lastTime = now;
  // Simulate in steps of at most 1/30 s: a slow frame runs extra steps instead
  // of slowing the game down (capped at 0.25 s after tab switches).
  let left = Math.min(0.25, real);
  const t0 = performance.now();
  while (left > 1e-6) { const step = Math.min(1 / 30, left); update(step); left -= step; }
  const t1 = performance.now();
  render(now);
  perfMeter(real, t1 - t0, performance.now() - t1);
  if (game.state === 'playing' && performance.now() - t0 < 9) bakeAhead();
  updatePedalSound(game.state === 'playing' && bike.airT <= 0 && !bike.crashed);
  const hidePause = game.state !== 'playing';
  if (ui.pauseBtn.hidden !== hidePause) ui.pauseBtn.hidden = hidePause;
  const hideSkip = !(game.tutorial && game.state === 'playing');
  if (tutUI.skip.hidden !== hideSkip) tutUI.skip.hidden = hideSkip;
  pumpUnlocks();
  requestAnimationFrame(frame);
}

resetGame();
showTitle();
requestAnimationFrame(frame);

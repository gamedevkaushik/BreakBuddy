'use strict';

/*
 * Short, safe movements for a 1-5 minute break, and tips, each tagged with the setups it suits.
 * Setups: sitStand (sit-stand desk), sitOnly (sitting desk), standOnly (standing desk, no chair),
 * home (sofa, bed, any chair). Each setup's list is rotated in order.
 *
 * - sitStand, sitOnly: you are getting up from sitting, so standing movements and walking.
 * - standOnly: your legs need a rest, so seated movements and leg relief (no calf raises or squats).
 * - home: counter the slump of sofa / bed work: chest, neck, upper back, hips; floor movements are fine.
 */

const ALL = ['sitStand', 'sitOnly', 'standOnly', 'home'];
const UP = ['sitStand', 'sitOnly', 'home']; // getting up from sitting

const MOVES = [
  // neck and shoulders
  { text: 'Neck: slowly tilt ear to shoulder, 15 s each side.', for: ALL },
  { text: 'Neck: 10 slow chin tucks: pull your chin straight back, ears over shoulders.', for: ALL },
  { text: 'Shoulders: 10 slow shoulder rolls backwards.', for: ALL },
  { text: 'Upper back: squeeze your shoulder blades together, hold 3 s, 10 times.', for: ALL },
  { text: 'Upper back: hug yourself and round your upper back for 15 s.', for: ALL },
  // chest and spine
  { text: 'Chest: clasp your hands behind your back and open the chest for 20 s.', for: UP },
  { text: 'Chest: forearm on a wall or door frame, turn gently away, 20 s each side.', for: UP },
  { text: 'Spine: gentle standing twist, 15 s each side.', for: UP },
  { text: 'Spine: seated twist, hand on the outside of the opposite knee, 15 s each side.', for: ['standOnly'] },
  { text: 'Back: on hands and knees, 8 slow cat-cows (round, then arch).', for: ['home'] },
  { text: 'Back: lie on your back, knees bent, arms out wide, and breathe slowly for 1 minute.', for: ['home'] },
  // hips and legs
  { text: 'Hips: lunge-style hip flexor stretch, 20 s each side.', for: UP },
  { text: 'Hips: hands on hips, 10 slow hip circles each way.', for: UP },
  { text: 'Hips: seated figure-4: ankle on the opposite knee, lean forward gently, 20 s each side.', for: ['standOnly', 'home'] },
  { text: 'Thighs: hold the desk, pull one heel towards your bottom, 20 s each side.', for: UP },
  { text: 'Legs: 10 slow squats, or stand up from your chair and sit down 10 times.', for: UP },
  { text: 'Legs: march on the spot for 60 s, knees up.', for: ['sitOnly', 'home'] },
  { text: 'Calves: 15 slow calf raises.', for: UP },
  { text: 'Hamstrings: sit, one leg straight, reach towards your toes, 20 s each side.', for: ['standOnly'] },
  // leg relief for standing desks
  { text: 'Legs: sit down, stretch your legs out and rest your feet up for 2 minutes.', for: ['standOnly'] },
  { text: 'Ankles: sitting, 10 ankle circles each way, each foot.', for: ['standOnly'] },
  { text: 'Feet: roll each foot over a ball or bottle for 30 s.', for: ['standOnly'] },
  { text: 'Feet: spread your toes wide, then rock heel to toe, 10 times.', for: ['standOnly'] },
  // hands and eyes
  { text: 'Wrists: arm out, gently pull the fingers back, 15 s each hand.', for: ALL },
  { text: 'Hands: spread your fingers wide then make a fist, 10 times, then 10 wrist circles.', for: ALL },
  { text: 'Eyes: rub your hands warm and cup them over closed eyes for 20 s.', for: ALL },
  { text: 'Eyes: look at your thumb, then at something far away, 10 times.', for: ALL },
  // walking
  { text: 'Walk to refill your water bottle.', for: ALL },
  { text: 'Walk a lap of the room or corridor.', for: ALL },
];

const TIPS = [
  { text: 'Blink slowly a few times; screens cut your blink rate.', for: ALL },
  { text: 'Had water recently? Take a few sips.', for: ALL },
  // chair
  { text: 'Posture check: shoulders down and relaxed, back against the chair.', for: ['sitStand', 'sitOnly'] },
  { text: 'Posture check: feet flat, knees about level with your hips.', for: ['sitStand', 'sitOnly'] },
  { text: "Posture check: top of the screen at eye level, about an arm's length away.", for: ['sitStand', 'sitOnly', 'standOnly'] },
  { text: 'Posture check: elbows about 90 degrees, wrists straight.', for: ['sitStand', 'sitOnly', 'standOnly'] },
  // sit-stand desk
  { text: 'Desk height: set it for both positions so your elbows are at about 90 degrees each time.', for: ['sitStand'] },
  // standing desk
  { text: 'Standing: keep your knees soft, not locked, and shift your weight now and then.', for: ['standOnly'] },
  { text: 'Standing: rest one foot on a low step or box, and swap feet now and then.', for: ['standOnly'] },
  { text: 'Standing: an anti-fatigue mat and supportive shoes make long standing much easier.', for: ['standOnly'] },
  // home
  { text: 'Raise the laptop on books or a stand so the top of the screen is near eye level.', for: ['home'] },
  { text: 'Put a cushion behind your lower back so you sit upright, not slumped.', for: ['home'] },
  { text: 'Avoid working lying down; sit up with your back supported.', for: ['home'] },
  { text: 'Feet supported: on the floor or a cushion, not tucked under you.', for: ['home'] },
  { text: 'A separate keyboard and mouse let you raise the laptop screen.', for: ['home'] },
];

const pick = (list, setup) => list.filter((m) => m.for.includes(setup)).map((m) => m.text);

function movesFor(setup) {
  return pick(MOVES, setup);
}

function tipsFor(setup) {
  return pick(TIPS, setup);
}

module.exports = { MOVES, TIPS, movesFor, tipsFor };

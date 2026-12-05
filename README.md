# Qiz

A panel quiz where the obvious answer costs you: points for right answers,
a penalty for the obvious-but-wrong answer, bonus points for interesting answers, and a final
Everybody Knows round, full of questions where the answer everyone "knows" is wrong. Play alone, or with friends with one phone as the host.

It's a plain web app (HTML, CSS, JavaScript, no build step) that installs on Android as an app
and works offline.

## Menu: difficulty and topics

The start page is just **Play now** and **Everybody Knows only**. Everything else is in the ☰
menu (or tap the settings line under the buttons):

- **Difficulty:** Easy, Medium, Hard or Mixed, for every mode. A game uses that level and only
  tops up from the nearest one if it runs out.
- **Topics:** Animals, Space, Chemistry, Human body, Science & nature, History, Geography,
  Food & drink, Words & culture. Narrow topics can mean shorter games, and best scores are only
  recorded with all topics on.
- **Play with friends**, your best scores, and how to play.

## Playing alone

Tap **Play now**: 10 main questions and 5 Everybody Knows questions, one choice each. Or tap
**Everybody Knows only** for 10 Everybody Knows questions. Right +10,
the trap −10, any other wrong answer 0. Your best score for each mode and difficulty is remembered on the device, and on
phones you can share your score at the end.

## Playing with friends

1. Tap "Playing with friends?" on the start page (or Play with friends in the menu) and enter 2–6 players and choose how many main and Everybody Knows questions to play.
2. Read each question and its options out loud.
3. When someone answers, tap their name, then the answer they gave:
   - right: +10, and the answer and an explanation appear
   - the trap (the obvious wrong answer): −10, with an alarm, and the question stays open
   - any other wrong answer: 0, and the question stays open
4. **★ +5** then a name gives a bonus for an interesting answer. **↶ Undo** reverses the last scoring tap.
5. **Nobody knows: reveal** shows the answer without scoring.

The game is saved as you go, so a reload or a closed tab can be resumed. Questions you've seen
are remembered on the device and not repeated until the round's pool runs out.

## Questions

All questions are in `questions.json`:

```jsonc
{
  "id": "gi-camel-hump",          // unique and stable (it's how "seen" is tracked)
  "round": "gi",                  // "main" or "gi" (Everybody Knows)
  "difficulty": 1,                // 1 easy, 2 medium, 3 hard
  "topic": "animals",             // a key of TOPICS in app.js
  "q": "What does a camel keep in its hump?",
  "options": ["Fat", "Water", "Air", "Milk"],   // 2–6, shuffled when shown
  "answer": 0,                    // index of the right option
  "trap": 1,                      // index of the obvious wrong option, or null
  "points": 10,                   // optional, defaults to 10
  "fact": "The hump is a store of fat…"
}
```

## Running it

Locally: `python3 -m http.server 8100` in this folder, then open http://localhost:8100.

On an Android phone it has to be served over HTTPS (or from localhost) for "Install app" and
offline mode to work. Any static host does: GitHub Pages, Cloudflare Pages, Netlify, or a web
server on your own machine with a trusted certificate. Open the page in Chrome, then use
⋮ → **Add to Home screen / Install app**.

After changing files, bump `CACHE` in `sw.js` if you want installed copies to pick up
the change on the next launch rather than the one after.

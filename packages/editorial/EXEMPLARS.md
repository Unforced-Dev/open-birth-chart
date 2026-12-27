# Editorial Exemplars

Samples that anchor the voice of the 626-entry corpus. Every entry stays at `status: "reviewed"`, so `resolve()` withholds it in production until it is approved, unless `SHOW_REVIEWED_NOTES` is `"true"` (as it is on openbirthchart.com).

**`tension`, which speaks to "you":**
- Up to four sentences, 360 characters at most; most notes run 40 to 60 words. A daily gate note is one sentence, 180 characters at most.
- It may say "you". Name the tradition once, early (`Western astrology`, `Vedic astrology`, `Human Design`, `the I Ching`). After that, a claim about the person needs *may, can, tends to* or *often*.
- Say what it's like on an ordinary day, including the cost. No flattery, no doom, no instructions. No Hallmark metaphors, no AI self-help cadence, no Gene Keys words.
- No two notes in the corpus share their first five words.

**`headline`:** A plain factual or structural label (e.g. `Saturn square or opposite natal Sun`, `Saturn Return`, `Venus Mahadasha`, `Hexagram 23, Bo`, `Channel 10–20`, `Quiet Sky`). Never a poetic metaphor or a doom title. `lint.js` gives each kind a plain-label shape (`HEADLINE_SHAPES`, error `STYLE_HEADLINE_NOT_PLAIN`) and fails known contrived or self-help phrases anywhere in an entry (`BANNED_CONTRIVED_AND_SELFHELP`, error `STYLE_CONTRIVED_CADENCE`).

**`question`:** `null` everywhere. Bond entries may carry short, practical `byContext` prompts for a given bond context (`romantic`, `friend`, `family`, `cofounder`).

**Checks.** `lint.js` checks length, sentence count, certainty about the reader (`STYLE_CERTAIN_ABOUT_READER`: "you" beside *always, never, must, will, won't, 'll, meant to, born to, bound to*; a flat "you are ..." still needs a human eye), the tradition's name on natal notes (`STYLE_NO_TRADITION`) and the Gene Keys wall.

---

## 1. Transit note — `transit.saturn.hard.sun`
*Tradition:* Western astrology · *Resolves:* `transit.saturn.square.sun`, `transit.saturn.opposition.sun`, `transit.saturn.square.sun.peak`

### Saturn square or opposite natal Sun

A boss, a deadline, or your own tiredness may ask if this is still worth the effort. In Western astrology, Saturn at a hard angle to your Sun goes with that question. You may feel older than you are for a while. Some plans may drop off the list, and the ones that stay can matter more to you.

- **Question:** `null`
- **Fact template:** `{transitBody} is {angle}° from your birth {natalPoint} ({orbDeg}° from exact, {direction}).`
- **Uncertainty note:** Without a birth time, your birth Sun can sit up to half a degree either way, which can move these dates by days, or by weeks when Saturn is slow.
- **Metrics:** Headline 35/46 chars · Summary 292/360 chars (4 sentences) · Question omitted · Style & IP wall: 0 errors, 0 warnings.

---

## 2. Bond note — `bond.hd.electromagnetic`
*Tradition:* Human Design · *Resolves:* `bond.hd.electromagnetic`

### Electromagnetic channel

When a gate in your chart meets its match in the other person's, the two make a whole channel. Human Design calls this electromagnetic and links it with a pull between people. Where it happens, you may feel more awake around each other. The same pull can rub, and time apart may come as a relief to both of you.

- **Default question:** `null`
- **Context prompts (`byContext`):**
  - **Romantic:** How do you balance the draw of this shared channel with separate routines?
  - **Friend:** Which shared activities energize both of you, and when does either person need space?
  - **Family:** How do you keep this shared pattern from turning into fixed family roles?
  - **Co-founder:** Which parts of the work belong to each partner so responsibilities stay clear?
- **Fact template:** `Your gate {gateA} and {otherName}'s gate {gateB} meet across channel {channelId}, linking {centerA} and {centerB}.`
- **Uncertainty note:** When either birth time is unknown and a gate sits near a boundary, this link is marked time-sensitive and may not hold across the full day.
- **Metrics:** Headline 23/46 chars · Summary 311/360 chars (4 sentences) · Style & IP wall: 0 errors, 0 warnings.

---

## 3. Hexagram note — `hexagram.23`
*Tradition:* I Ching · *Resolves:* `hexagram.23`

### Hexagram 23, Bo

One firm line is left at the top of Hexagram 23, with five yielding lines under it. The I Ching pictures a bed losing its legs, and one large fruit left uneaten. You may be down to the last of something: a lease, a habit, a box of papers. Clearing it out can leave the room bare.

- **Question:** `null`
- **Fact template:** `Hexagram {hexagramNumber} ({upperTrigram} over {lowerTrigram}, line {line}): five yielding lines beneath one firm line at the top.`
- **Uncertainty note:** The hexagram number usually holds across the birth day; the line number can shift if the birth time is unknown.
- **IP provenance:** Original prose from hexagram 23's structure (mountain over earth) and James Legge's 1882 public-domain translation. Zero Wilhelm/Baynes title, zero Gene Keys triad/ring/sequence words, zero Human Design keynotes.
- **Metrics:** Headline 15/46 chars · Summary 279/360 chars (4 sentences) · Question omitted · Style & IP wall: 0 errors, 0 warnings.

---

## 4. Natal note — `natal.hd.type.generator`
*Tradition:* Human Design · *Resolves:* `natal.hd.type.generator`

### Generator

Your Sacral center is defined and no motor reaches your Throat, so Human Design calls you a Generator. The system says your energy wakes up in response. Something arrives, and your gut often leans in or pulls away before your mind has an opinion. Work you start only because you think you should can leave that energy flat.

- **Question:** `null`

---

## 5. Daily gate note — `daily.gate.23`
*Tradition:* Human Design · *Resolves:* `daily.gate.23`

### Gate 23 (headline: Hexagram 23, Bo)

What seems plain to you may baffle the table under Gate 23, where Human Design has a strange thought look for words.

- **Question:** `null`
- **Fact template:** `Today's {body} passes through gate {gate}.{line}.`
- **Rule:** One sentence, 180 characters at most. It shows beside the gate the Sun or Moon is in today, so it must not repeat what the hexagram note of the same number says.

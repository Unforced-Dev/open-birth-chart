/**
 * Human Design Interpretive Glossary & Canonical Metadata.
 * Ported from open-human-design/src/lib/glossary.js with Natal helpers.
 *
 * Pure data, zero DOM — safe to import from Node tests, Worker, and SPA.
 * Human Design terms only; Gene Keys labels live in gk-labels.js.
 */

// Universal line themes (1–6), used on Line and Profile detail cards.
export const LINE_THEMES = Object.freeze({
  1: { name: 'Investigator', text: 'The foundation. You may want to study a thing and get to the bottom of it before you act. Others often come to rely on how well you know it.' },
  2: { name: 'Hermit', text: 'The natural. You may be good at something without seeing it as a skill, and others often spot it first. It tends to grow in time alone, and can vanish when you are asked to perform.' },
  3: { name: 'Martyr', text: 'Trial and error. You tend to learn by doing and by finding out what fails. It can be messy, and it often leaves you knowing what holds up.' },
  4: { name: 'Opportunist', text: 'The networker. Your chances often come through friends and people you already know. A cold introduction may get you much less.' },
  5: { name: 'Heretic', text: 'The projected one. People may expect a practical answer from you before they know you well. When it works you are often trusted with more, and when it doesn\'t the same hope can turn to blame.' },
  6: { name: 'Role Model', text: 'The example. Human Design describes three stages: trial and error until about thirty, a long stretch of watching from a step back, then a time when others may look to you for how it is done.' }
});

// Practical "how to live it" guidance per Human Design type.
export const TYPE_GUIDANCE = Object.freeze({
  manifestor: 'Human Design\'s advice to Manifestors is to start things, and to tell people first. You may get further on your own urge than by waiting to be asked. The friction you meet often comes from people who were surprised. Peace is the usual sign that this is working, and anger the usual sign that it isn\'t.',
  generator: 'For Generators, Human Design\'s advice is to wait for something to respond to. An offer, a question, or a broken shelf can all count, and your gut\'s yes or no is the guide. Work you like can use up your whole day and still leave you content at the end of it. When frustration sets in, you may have pushed, or said yes to the wrong thing.',
  manifestingGenerator: 'Human Design tells Manifesting Generators to respond first, then let people know before they move. Your route may look messy from outside, and that can be how you work best. If you feel frustrated or angry, you may have moved before your gut had answered.',
  projector: 'Projectors, in Human Design, do best when they are recognized and invited in. That applies mostly to the big things: work, love, and where you live. Being good at something you have studied often brings the invitation, and success tends to follow. Bitterness is a common result of advice nobody asked for.',
  reflector: 'Human Design tells Reflectors to take about a month over a big decision. Where you are and who you are with can change how you feel, so the right place matters a great deal. A place that suits you may keep surprising you. Disappointment that lasts can mean the place is wrong for you.'
});

// Circuit group descriptions.
export const CIRCUIT_DESC = Object.freeze({
  individual: 'The Individual circuit is the energy of mutation and uniqueness — the drive to be yourself, follow your own knowing, and bring something genuinely new into the world. It empowers through difference, and its melancholy is the doorway to creative breakthrough. This is the current of the artist, the rebel, the one who can\'t help being authentic; it moves in pulses, not on demand.',
  tribal: 'The Tribal circuit is the energy of support, family and resources — bargains, loyalty, and taking care of your own. It builds and sustains community through agreements and material security. Its concern is survival and continuity: who is provided for, who can be relied on, and what is promised. Tribal energy is emotional and touch-based, felt rather than reasoned.',
  collective: 'The Collective circuit is the energy of sharing — patterns, logic and experience offered to all of humanity. It runs in two streams: the Logic stream, which tests what works and builds reliable, repeatable systems, and the Sensing (abstract) stream, which makes meaning out of lived experience. This is how humanity learns, plans and evolves together.',
  integration: 'The Integration circuit is the energy of self-empowerment and survival — a tight cluster of channels linking the Self, Throat, Spleen and Sacral, focused on the individual thriving in the moment. It is the most self-referential current in the design: spontaneous, instinctive and quick, here to empower the self first so that it can then empower the collective.'
});

// Canonical HD planet-column order (Nodes before Moon), glyphs and names.
export const PLANET_ORDER = Object.freeze([
  'sun', 'earth', 'northNode', 'southNode', 'moon', 'mercury',
  'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto'
]);

export const PLANET_GLYPHS = Object.freeze({
  sun: '☉', earth: '⊕', moon: '☽', northNode: '☊', southNode: '☋',
  mercury: '☿', venus: '♀', mars: '♂', jupiter: '♃', saturn: '♄',
  uranus: '♅', neptune: '♆', pluto: '♇'
});

/** Return the text-presentation glyph (with U+FE0E so platforms never draw color emoji). */
export function planetGlyph(planet) {
  const key = normalizePlanetKey(planet);
  const g = PLANET_GLYPHS[key];
  return g ? `${g}\uFE0E` : '';
}

export const PLANET_NAMES = Object.freeze({
  sun: 'Sun', earth: 'Earth', moon: 'Moon', northNode: 'North Node',
  southNode: 'South Node', mercury: 'Mercury', venus: 'Venus', mars: 'Mars',
  jupiter: 'Jupiter', saturn: 'Saturn', uranus: 'Uranus', neptune: 'Neptune',
  pluto: 'Pluto'
});

export const SLUG_TO_PLANET = Object.freeze({
  sun: 'sun', earth: 'earth', moon: 'moon',
  'north-node': 'northNode', northNode: 'northNode',
  'south-node': 'southNode', southNode: 'southNode',
  mercury: 'mercury', venus: 'venus', mars: 'mars', jupiter: 'jupiter',
  saturn: 'saturn', uranus: 'uranus', neptune: 'neptune', pluto: 'pluto'
});

export const PLANET_TO_SLUG = Object.freeze({
  sun: 'sun', earth: 'earth', moon: 'moon',
  northNode: 'north-node', southNode: 'south-node',
  mercury: 'mercury', venus: 'venus', mars: 'mars', jupiter: 'jupiter',
  saturn: 'saturn', uranus: 'uranus', neptune: 'neptune', pluto: 'pluto'
});

export function normalizePlanetKey(raw) {
  return SLUG_TO_PLANET[String(raw || '')] || String(raw || '');
}

// What each planet colors in a gate it activates.
export const PLANET_TEXT = Object.freeze({
  sun: 'The light you shine. The Sun carries the largest share of your energy, so the gate it sits in is a theme people meet in you first.',
  earth: 'What keeps you steady. Earth always sits opposite the Sun and shows where you find your footing when life pulls you around.',
  northNode: 'The road ahead. The North Node colors the environments and themes that open up in the second half of life.',
  southNode: 'The road behind. The South Node colors the places and themes that shaped you in the first half of life.',
  moon: 'What moves you. The Moon describes the drive underneath your choices, the thing you keep returning to.',
  mercury: 'What you\'re here to say. Mercury shows the kind of thought you most want to put into words.',
  venus: 'Your values. Venus shows what you care about getting right, and where your sense of fairness lives.',
  mars: 'Where you grow up. Mars marks an area of immature, restless energy that matures through experience.',
  jupiter: 'Where you are protected. Jupiter shows the principle that brings you good fortune when you honor it.',
  saturn: 'Where you are tested. Saturn shows the principle that brings consequences when you ignore it.',
  uranus: 'Where you are unusual. Uranus marks a theme you approach in your own unexpected way.',
  neptune: 'Where things blur. Neptune shows a theme that is hard to see clearly but quietly shapes you.',
  pluto: 'Where you meet deep truth. Pluto marks a slow, transforming theme that works on you over a lifetime.'
});

export const SIDE_TEXT = Object.freeze({
  design: 'Design (red) is calculated about 88 days before birth. It describes body-level themes you live without thinking about them; others often see them in you more clearly than you do.',
  personality: 'Personality (black) is the moment of birth. It describes the themes you recognise as yourself, the ones you can name and reflect on.'
});

export const SUBSTRUCTURE_TEXT = Object.freeze({
  color: 'Color (1–6) is the motivation and style under the line.',
  tone: 'Tone (1–6) is the sense you take in the world through.',
  base: 'Base (1–5) is the most fundamental layer, how this energy is grounded in the body.'
});

export const AUTHORITY_TEXT = Object.freeze({
  'Emotional Authority': 'Your feelings tend to move in a wave, up and down over hours or days. One moment rarely shows the whole picture. A decision often looks clearer once you have felt it from a few places on that wave. Human Design trusts the answer that is still there when you are calm.',
  'Sacral Authority': 'Human Design treats your gut\'s first response as the one to trust. Having someone ask you yes-or-no questions often helps it speak. It has less to say about plans that are far off.',
  'Splenic Authority': 'Your body may know in an instant. The first faint sense of ease or unease is the signal Human Design listens for. It is easy to miss on a busy day.',
  'Ego/Heart Authority': 'Your willpower tends to speak for you. Human Design looks at what you want and what you are willing to promise. When you hear yourself say "I want this" and mean it, that is often the answer. "I should" is usually a weaker sign.',
  'Self-Projected Authority': 'Human Design treats your own words as the guide, more than what anyone says back. Talking a decision through with someone you trust often helps, as long as they mostly listen. Notice which plans sound like you when you describe them.',
  'Mental/Environment': 'Human Design finds no inner authority in the body here, so clarity tends to come from outside it. The right place and a few good listeners can help. If a choice sounds different to you in different rooms, that is worth noticing.',
  'Lunar Authority': 'You may take in a lot from the people and places around you, so one day\'s view can mislead. Human Design suggests letting a big decision wait about 28 days, one cycle of the Moon. What stays the same as the month turns is often what to go by.'
});

export const DEFINITION_TEXT = Object.freeze({
  'No Definition': 'No centers are defined, so everything you meet passes through you. You read the people and places around you with rare clarity, and you need to choose them carefully.',
  'Single Definition': 'All of your defined centers connect into one continuous flow. You tend to process on your own and feel complete in yourself.',
  'Split Definition': 'Your defined centers form two separate areas. You may feel drawn to people who bridge the gap, and sometimes need a little time or company to bring both halves together.',
  'Triple Split Definition': 'Your defined centers form three separate areas. You do well moving between many people and places; time in public spaces helps you connect your own pieces.',
  'Quadruple Split Definition': 'Your defined centers form four separate areas. This rare configuration processes slowly and steadily; allow plenty of time before settling on a direction.'
});

export const DEFINED_TEXT = Object.freeze({
  defined: 'A defined center is colored in. Its energy is consistent: you carry it all the time, and others feel it from you.',
  undefined: 'An undefined center is white but has at least one active gate. You take this energy in from others and from the world, and you can become wise about it.',
  open: 'An open center is white with no active gates at all. It is completely open to whatever comes in, which makes it a place of deep learning.',
  uncertain: 'This center sits on a birth-time boundary: depending on the exact time within your birth-time window, it may be defined or undefined.'
});

// Variable: the four arrows.
export const VARIABLE_TEXT = Object.freeze({
  determination: { label: 'Determination', sub: 'How your body takes in nourishment', text: 'The Design Sun\'s color and tone describe the conditions under which your body digests well. Treat it as an experiment, not a rule.' },
  environment: { label: 'Environment', sub: 'Where you thrive', text: 'The Design Node\'s color describes the kind of place where your body feels right and your clarity comes easily.' },
  perspective: { label: 'Perspective', sub: 'How your mind sees', text: 'The Personality Node\'s color describes what your mind naturally notices and the angle it takes on things.' },
  motivation: { label: 'Motivation', sub: 'What moves you', text: 'The Personality Sun\'s color describes the underlying reason you do what you do, the drive beneath your choices.' }
});

export const VARIABLE_COLOR_TABLE = Object.freeze({
  determination: {
    1: { name: 'Appetite', description: 'Eat simple, one thing at a time. Consecutive diet.' },
    2: { name: 'Taste', description: 'Sensitive palate. Open or closed taste preferences.' },
    3: { name: 'Thirst', description: 'Temperature sensitivity. Hot or cold food/drink.' },
    4: { name: 'Touch', description: 'Environment affects digestion. Calm surroundings needed.' },
    5: { name: 'Sound', description: 'Acoustic environment matters. Sound affects metabolism.' },
    6: { name: 'Light', description: 'Light conditions affect eating. Direct or indirect light.' }
  },
  environment: {
    1: { name: 'Caves', description: 'Enclosed, protected, selective spaces. Privacy and shelter.' },
    2: { name: 'Markets', description: 'Places of exchange and gathering. Commercial, busy spaces.' },
    3: { name: 'Kitchens', description: 'Transformative spaces. Where things are heated and prepared.' },
    4: { name: 'Mountains', description: 'Elevated spaces. Higher altitude, views, expansive.' },
    5: { name: 'Valleys', description: 'Acoustically rich environments. Sounds and resonance.' },
    6: { name: 'Shores', description: 'Transitional spaces. Edges, boundaries, thresholds.' }
  },
  perspective: {
    1: { name: 'Survival', description: 'Awareness focused on security and self-preservation.' },
    2: { name: 'Possibility', description: 'Open, optimistic view. Sees potential everywhere.' },
    3: { name: 'Power', description: 'Focused on influence and impact. Sees dynamics of control.' },
    4: { name: 'Wanting', description: 'Driven by desire. Sees what is needed or missing.' },
    5: { name: 'Probability', description: 'Analytical, practical view. Calculates odds and outcomes.' },
    6: { name: 'Personal', description: 'Introspective, self-reflective view. Deeply personal lens.' }
  },
  motivation: {
    1: { name: 'Fear', description: 'Motivated to understand the unknown. Natural researcher and learner.' },
    2: { name: 'Hope', description: 'Motivated by patience and trust. Waits and observes before acting.' },
    3: { name: 'Desire', description: 'Motivated to move and organize. Initiates with purpose.' },
    4: { name: 'Need', description: 'Motivated by service. Identifies what must be done for the collective.' },
    5: { name: 'Guilt', description: 'Motivated by deep responsibility. Driven to fix and manage.' },
    6: { name: 'Innocence', description: 'Motivated by non-doing. Shows up without agenda or expectation.' }
  }
});

export const COGNITION_TYPES = Object.freeze({
  1: { name: 'Smell', description: 'Information processed through scent and atmospheric frequencies.' },
  2: { name: 'Taste', description: 'Information processed through the mouth and palate.' },
  3: { name: 'Outer Vision', description: 'Aesthetically oriented. Processes through what is seen externally.' },
  4: { name: 'Inner Vision', description: 'Visualization and imagination. Sees beyond the physical.' },
  5: { name: 'Feeling', description: 'Sensing vibes and subtle energies. Processes through touch and feel.' },
  6: { name: 'Touch', description: 'Information through hands and physical contact. Tactile intelligence.' }
});

export const ARROW_TEXT = Object.freeze({
  left: 'Left-facing arrows are focused and strategic: active, specific, and good at concentrating on what matters.',
  right: 'Right-facing arrows are receptive and peripheral: they take in the whole field and work best without forcing.'
});

export const CROSS_TEXT = 'Your Incarnation Cross is formed by the gates of your Personality and Design Sun and Earth. Together they carry most of the chart\'s energy and describe a life theme that unfolds over time, not a task to complete.';

export const ANGLE_TEXT = Object.freeze({
  'Right Angle': 'A Right Angle cross is personal: your path is your own, and it unfolds through your own experience.',
  'Left Angle': 'A Left Angle cross is transpersonal: your path unfolds through the people you meet and the bonds you form.',
  Juxtaposition: 'A Juxtaposition cross is fixed: a steady, particular path that stays true to itself.'
});

// Connection: the four ways two charts share a channel (shared with /bond).
export const CONNECTION_TYPES = Object.freeze({
  electromagnetic: { label: 'Electromagnetic', color: 'var(--ochre)', text: 'Each of you carries one half of a channel — together you complete it, generating energy neither has alone. It often shows up as a strong draw toward each other, with some friction riding along.' },
  companionship: { label: 'Companionship', color: 'var(--circuit-integration)', text: 'You both already have the whole channel — shared, stable common ground where you simply "get" each other with no effort.' },
  compromise: { label: 'Compromise', color: 'var(--circuit-collective)', text: 'One of you has the full channel, the other only half of it. The full-channel person sets the tone here; the other gets drawn into their frequency — workable, but it asks for give and take.' },
  dominance: { label: 'Dominance', color: 'var(--ink-3)', text: 'One of you has the full channel and the other has nothing in it. That energy flows one way, consistently conditioning the open person — powerful, and worth being conscious of.' }
});

export const PENTA_TEXT = 'A Penta is the small-group form of a team, three to five people. Each defined center someone brings fills a role the group needs; roles nobody fills show where the group leans on outside help.';

export const STRATEGY_PRACTICE = Object.freeze({
  manifestor: 'Before you act, tell the people it affects. It often clears the way.',
  generator: 'Let something come to you first, then notice your gut\'s yes or no before you commit.',
  manifestingGenerator: 'Respond first, then tell people before you move fast.',
  projector: 'Wait to be recognized and invited into the big things: work, love, where you live.',
  reflector: 'Give a big decision about a month, and notice how you feel in different places and with different people.'
});

export const AUTHORITY_PRACTICE = Object.freeze({
  'Emotional Authority': 'Next decision: don\'t answer on a high or a low. Sleep on it and see what still feels right once you\'re calm.',
  'Sacral Authority': 'Next decision: have someone ask you yes-or-no questions, and trust the sound or pull in your body before your mind joins in.',
  'Splenic Authority': 'Next decision: catch the first quiet hunch. It often comes once, before your mind starts to argue.',
  'Ego/Heart Authority': 'Next decision: ask whether you want it enough to promise it. If not, it can wait.',
  'Self-Projected Authority': 'Next decision: talk it through out loud with someone you trust, and listen to what you hear yourself say.',
  'Mental/Environment': 'Next decision: talk it over with people you trust, somewhere that feels right, and notice what becomes clear.',
  'Lunar Authority': 'Next decision: give it about a month, talk it over along the way, and see what stays the same.'
});

export const CENTER_NOTICE = Object.freeze({
  head: 'Notice when other people\'s questions start to feel like puzzles you have to solve.',
  ajna: 'Notice the urge to sound certain. Not holding one fixed view is a strength here.',
  throat: 'Notice the pressure to speak up to be seen. Your words land best when the moment asks for them.',
  g: 'Notice how places and people shape your sense of direction. The right place matters more than a fixed plan.',
  heart: 'Notice promises made to prove yourself. You don\'t have to earn your worth.',
  spleen: 'Notice holding on to people, habits or places because letting go feels unsafe.',
  solar: 'Notice when you are feeling other people\'s moods, and how often you dodge friction to keep the peace.',
  sacral: 'Notice when enough is enough. You can borrow others\' energy, but you can\'t keep their pace forever.',
  root: 'Notice the rush to finish things just to make the pressure stop.'
});

export const HD_GLOSSARY = Object.freeze({
  LINE_THEMES,
  TYPE_GUIDANCE,
  CIRCUIT_DESC,
  PLANET_ORDER,
  PLANET_GLYPHS,
  PLANET_NAMES,
  PLANET_TEXT,
  SIDE_TEXT,
  SUBSTRUCTURE_TEXT,
  AUTHORITY_TEXT,
  DEFINITION_TEXT,
  DEFINED_TEXT,
  VARIABLE_TEXT,
  VARIABLE_COLOR_TABLE,
  COGNITION_TYPES,
  ARROW_TEXT,
  CROSS_TEXT,
  ANGLE_TEXT,
  CONNECTION_TYPES,
  PENTA_TEXT,
  STRATEGY_PRACTICE,
  AUTHORITY_PRACTICE,
  CENTER_NOTICE
});

/**
 * What every fixture must keep. Written by hand, not derived from the HTML by a script, so that it cannot repeat a
 * mistake the converter makes.
 *
 * slides[].text     strings that must be on that slide; the first one is the slide's marker: it must be on no other slide
 * slides[].backdrop true: the background must come back as a picture; false: it must not; left out: either is fine
 * slides[].notes    strings that must be in the speaker notes
 * slides[].colors   points (shares of width and height) whose colour in the result's pictures must match the browser's
 * slides[].at       {text: [x, y]}: where the text box begins, in shares of width and height; null: not looked at
 * slides[].faces    {text: [latin, east]}: the typefaces of that text; null: not looked at
 * slides[].nowrap   texts in a box whose lines must not turn over
 * slides[].yellow   a picture on the slide is yellow for at least this share
 * absent            strings that must be nowhere in the file
 * size              aspect ratio, default 16:9
 */
const CORNERS = [[0.03, 0.04], [0.97, 0.04], [0.03, 0.96], [0.97, 0.96], [0.5, 0.05]];

export const fixtures = [
  { file: 'display-none.html', absent: ['Previous', 'Keyboard shortcuts', 'Swipe for the timer'], slides: [
    { text: ['Bread at home', 'Four ingredients, one evening, no machine.'] },
    { text: ['What goes in', 'Flour', '500 g', 'Water', '350 g', 'Salt', '10 g', 'Yeast', '2 g'] },
    { text: ['Overnight rise', 'Cover the bowl and leave it on the counter for twelve hours.'] },
    { text: ['Into the oven', 'Heat the pot to 240 degrees', 'Bake thirty minutes with the lid on', 'Bake fifteen more without it'] },
    { text: ['Cool before cutting', 'One hour on a rack. The crumb is still setting.'] }] },
  { file: 'visibility-opacity.html', slides: [
    { text: ['Night trains', 'Sleep in one city, wake in another.'] },
    { text: ['Who rides them', 'Families, students and people who dislike airports.', 'Half of all tickets are sold within ten days of departure.'] },
    { text: ['Three kinds of berth', 'Seat, couchette and private cabin.'] },
    { text: ['Book early', 'Cabins for July are gone by March.'] }] },
  { file: 'translate-track.html', slides: [
    { text: ['Harbour walk', 'Two kilometres, five stops.'] },
    { text: ['The lighthouse', 'Built in 1887 from local granite.', 'Open on weekends from ten to four.'] },
    { text: ['Fish market', 'Arrive before seven to see the auction.'] },
    { text: ['Rope factory', 'The longest room in town: 320 metres.'] },
    { text: ['Ferry home', 'Every twenty minutes until midnight.'] }] },
  { file: 'scroll-snap.html', slides: [
    { text: ['Bees in the city', 'Why rooftops make good homes for hives.'] },
    { text: ['More flowers than fields', 'Balconies bloom from March to October.'] },
    { text: ['Fewer sprays', 'Parks stopped using pesticides in 2009.'] },
    { text: ['Start with one hive', 'Ask your neighbours first.'] }] },
  { file: 'stack-active.html', slides: [
    { text: ['Repair cafe', 'Bring it broken, take it home working.'] },
    { text: ['Toasters first', 'Nine out of ten need only a new fuse.'] },
    { text: ['Volunteers wanted', 'Sewing, soldering and patience.'] }] },
  { file: 'canvas-background.html', slides: [
    { text: ['Tides', 'The sea breathes twice a day.'], backdrop: true, colors: CORNERS },
    { text: ['The moon pulls', 'Water follows with a delay.'], backdrop: true, colors: CORNERS },
    { text: ['Spring and neap', 'Sun and moon agree, then argue.'], backdrop: true, colors: CORNERS }] },
  { file: 'webgl-background.html', slides: [
    { text: ['Northern lights', 'Wind from the sun, seen from below.'], backdrop: true, colors: CORNERS },
    { text: ['Where to look', 'North, away from street lamps.'], backdrop: true, colors: CORNERS }] },
  { file: 'gradients.html', slides: [
    { text: ['Colour theory', 'Mixing light is not mixing paint.'], backdrop: true, colors: CORNERS },
    { text: ['Warm glow', 'Edges guide the eye.'], backdrop: true, colors: CORNERS },
    { text: ['One flat green', 'Sometimes plain is best.'], backdrop: false },
    // three points inside the ring, one in each colour
    { text: ['The wheel', 'Three primaries, equal shares.'], colors: [[0.85, 0.22], [0.79, 0.46], [0.71, 0.25]] }] },
  { file: 'entrance.html', slides: [
    { text: ['Moving house', 'Six weeks before: sort everything.', 'Sell, give away or keep.'] },
    { text: ['Boxes', 'Small boxes for books, large ones for pillows.'] },
    { text: ['Label two sides', 'Room on one, contents on the other.'] },
    { text: ['Moving day', 'Keep the kettle and the keys with you.'] }] },
  { file: 'entrance-script.html', slides: [
    { text: ['Beach clean-up', 'Gloves are at the gate.'], at: { 'Gloves are at the gate.': [0.1, null] } },
    { text: ['Bring along', 'A hat', 'A bottle of water', 'One friend'] },
    { text: ['Collected so far', '640 bags of rubbish'] },
    { text: ['Three tides'], yellow: 0.28 }] },
  { file: 'fonts.html', slides: [
    { text: ['Library hours', 'Open until nine.'], faces: { 'Library hours': ['Arial', null] } },
    { text: ['Reading room', 'Quiet, please.'], faces: { 'Reading room': ['Arial', null] } },
    { text: ['本を返す', '入口の箱に入れてください。'], faces: { '本を返す': ['Georgia', 'Yu Mincho'], '入口の箱に入れてください。': ['Arial', 'Yu Gothic'] } }] },
  { file: 'lists.html', slides: [
    { text: ['Spring', 'Peas sow in March · 4 rows', 'Radish every two weeks until June', 'Spinach in the shade', 'Summer', 'Beans and more beans', 'Courgettes, two plants at most'],
      nowrap: ['Radish every two weeks until June', 'Courgettes, two plants at most'] },
    { text: ['Autumn', 'Lift the potatoes on a dry day and leave them out', 'Garlic goes in before the first hard frost', 'Winter'] }] },
  { file: 'steps.html', steps: [0, 3, 1, 2], slides: [
    { text: ['First aid in four steps', 'Read it once, remember it for years.'] },
    { text: ['Check', 'Is the place safe for you?', 'Speak loudly and tap the shoulder.', 'Look for breathing.'] },
    { text: ['Call', 'Shout for help.', 'Dial the emergency number.'] },
    { text: ['Press', 'Hard and fast, in the middle of the chest.', 'Do not stop until help arrives.'] }] },
  { file: 'scaled-720.html', headingPt: 48, slides: [ // 64 px of 1280 is 48 pt of 960
    { text: ['Small theatre', 'Sixty seats and a borrowed piano.'] },
    { text: ['Ticket prices', 'Twelve for adults, six for children.'] },
    { text: ['Opening night', 'The first Friday of May.'] }] },
  { file: 'nested-sections.html', absent: ['Use the space bar'], slides: [
    { text: ['Bicycle lanes', 'A plan for the old town.'] },
    { text: ['Where we are', 'Four kilometres, mostly paint.'] },
    { text: ['What we heard', 'Two hundred letters in one month.'] },
    { text: ['What we measured', 'Cars pass at less than a metre.'] },
    { text: ['What comes next', 'Build the river route first.'] }] },
  { file: 'cjk.html', slides: [
    { text: ['一杯茶的时间', '水温八十五度，浸泡三分钟。', 'Green tea 每杯 3 克，可以冲泡两次。'], lang: 'zh' },
    { text: ['お茶の時間', 'お湯は八十度まで冷ましてから注ぎます。'], lang: 'ja' },
    { text: ['차 한 잔의 시간', '물을 끓인 뒤 잠시 식혀 주세요.'], lang: 'ko' }] },
  { file: 'notes-aside.html', slides: [
    { text: ['Compost', 'Waste in, soil out.'], notes: ['Pass the jar of soil around the room.'] },
    { text: ['Green and brown', 'One part kitchen, two parts leaves.'], notes: ['Ask who has a garden.', 'Mention the smell only if asked.'] },
    { text: ['Wait a season', 'Turn it once a month.'], notes: ['Finish before the bell.'] },
    { text: ['Questions', 'There are no notes here.'], notes: [] }] },
  { file: 'notes-json.html', slides: [
    { text: ['Star maps', 'Finding north without a phone.'], notes: ['Dim the lights before you start.'] },
    { text: ['The plough', 'Follow the two end stars upward.'], notes: ['Point at the window.'] }] },
  { file: 'single-page.html', slides: [
    { text: ['Water use at home', '41 L', 'showers and baths', '33 L', 'flushing toilets', '17 L', 'washing clothes'] }] },
  { file: 'ratio-4x3.html', size: 4 / 3, slides: [
    { text: ['Village choir', 'Twenty voices and a cold church.'] },
    { text: ['Spring concert', 'Bring a cushion.'] }] },
];

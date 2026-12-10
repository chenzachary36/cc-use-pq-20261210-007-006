export const tones = { road: '#536d8a', river: '#147489', sea: '#047464' };

function point(place, width, height) {
  return [place.x * width / 100, place.y * height / 100];
}

export function drawNetwork(canvas, layout, legs, selected) {
  const { width, height } = canvas;
  const context = canvas.getContext('2d');
  context.clearRect(0, 0, width, height);
  const positions = new Map(layout.facilities.map(place => [place.id, point(place, width, height)]));
  const drawn = new Set();
  for (const leg of legs) {
    const key = leg.from + '/' + leg.to;
    if (drawn.has(key)) continue;
    drawn.add(key);
    context.beginPath();
    context.setLineDash(leg.mode === 'sea' ? [9, 5] : []);
    context.strokeStyle = tones[leg.mode];
    context.lineWidth = 4;
    context.moveTo(...positions.get(leg.from));
    context.lineTo(...positions.get(leg.to));
    context.stroke();
  }
  context.setLineDash([]);
  context.font = '15px sans-serif';
  context.fillStyle = '#183148';
  for (const place of layout.facilities) {
    const [x, y] = positions.get(place.id);
    context.beginPath();
    context.fillStyle = selected === place.id ? '#bc691a' : '#183148';
    context.arc(x, y, selected === place.id ? 8 : 6, 0, 2 * Math.PI);
    context.fill();
    context.textAlign = x > width * .8 ? 'right' : x < width * .15 ? 'left' : 'center';
    context.fillText(place.label, x, y - 13);
  }
}

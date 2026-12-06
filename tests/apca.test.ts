/** APCA contrast against the published reference values. Run with `npm test`. */
import { apcaContrast, parseColor, readable } from '../src/apca';
let fails = 0;
const ok = (c: boolean, msg: string) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (!c) fails++; };
const near = (a: number, b: number, tol = 0.1) => Math.abs(a - b) <= tol;
console.log('# apca');
const bw = apcaContrast('#000000', '#ffffff'), wb = apcaContrast('#ffffff', '#000000');
ok(near(bw, 106.04), `black on white = Lc 106.04 (${bw.toFixed(2)})`);
ok(near(wb, -107.88), `white on black = Lc -107.88 (${wb.toFixed(2)})`);
const g = apcaContrast('#888888', '#ffffff'), gi = apcaContrast('#ffffff', '#888888');
ok(near(g, 63.06, 0.2), `#888 on white = Lc 63.06 (${g.toFixed(2)})`);
ok(near(gi, -68.54, 0.2), `white on #888 = Lc -68.54 (${gi.toFixed(2)})`);
ok(apcaContrast('#123456', '#123456') === 0, 'same colour = 0');
ok(parseColor('color(display-p3 1 0.5 0)')?.g === 127.5 && parseColor('rgba(10, 20, 30, 0.5)')?.a === 0.5 && parseColor('rgb(1 2 3 / 50%)')?.a === 0.5 && parseColor('#abc')?.r === 0xaa, 'parses hex, rgb() and rgba()');
ok(readable('#19f0ff', '#000000', 60, 'fill') === '#19f0ff', 'a bright accent stays as it is');
const ink = readable('#ff2bd6', '#06070e', 60, 'text'), fill = readable('#ff2bd6', '#000000', 60, 'fill');
ok(Math.abs(apcaContrast(ink, '#06070e')) >= 60 && Math.abs(apcaContrast('#000000', fill)) >= 60 && ink !== '#ffffff', `magenta lightened just enough (${ink}, ${fill})`);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);

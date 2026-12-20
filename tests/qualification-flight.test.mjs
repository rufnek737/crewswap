// 자격 유지 비행은 Crew Notes 에만 적힌다(2026-12-20 Kay 1/4 YNJ) — 그 비행만 잠근다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRosterToSchedules } from '../worker/index.js';

const head = ['Date','Pairing','DC','C/I (L)','C/O (L)','Activity','Flt','From','STD (L)','STD','To','STA (L)','STA','AC/Hotel','BLH','CC','Pos'];
const row = c => `<tr>${c.map(x => `<td>${x}</td>`).join('')}</tr>`;
const flight = (date, pairing, act, from, to, ci = '1345', co = '') => row([date, pairing, 'TL', ci, co, act, `7C ${act}`, from, '1555', '1555', to, '1825', '1825', '7M8', '2:30', '', '']);
const page = (rows, notes) => `<select><option>JAN27</option></select><table>${row(head)}${rows.join('')}</table>
  <div><h3>Sum</h3>Total BLH: 66:10</div><div><h3>Crew Notes</h3><table><tr>${notes}</tr></table></div>
  <div><h3>Report Notes</h3></div><table><tr><td>OFC</td><td>Office Duty</td></tr></table>`;
const ynj = [flight('Mon 04 Jan', 'F8903', '8903', 'ICN', 'YNJ'), flight('', '', '8904', 'YNJ', 'ICN', '', '2305')];
const other = [flight('Thu 07 Jan', 'F109A', '109', 'GMP', 'CJU')];
const locked = html => parseRosterToSchedules(html).schedules.filter(s => s.lockReason).map(s => s.day);
const note = (d, t) => `<td>${d} 1500</td><td>${t}</td>`;

test('메모에 적힌 날의 그 공항 비행만 잠근다', () => {
  const html = page([...ynj, ...other], note('04Jan27', 'YNJ 자격 유지를 위한 비행 배정'));
  assert.deepEqual(locked(html), [4]);
  assert.match(parseRosterToSchedules(html).schedules[0].lockReason, /자격 유지 비행.*SWAP 불가/);
});
test('띄어쓰기·하루 어긋난 날짜도 잡고, 같은 날짜의 다른 공항은 잠그지 않는다', () => {
  assert.deepEqual(locked(page([...ynj, ...other], note('03Jan27', 'YNJ 자격유지를 위한 비행 배정'))), [4]);
  assert.deepEqual(locked(page([...ynj, ...other], note('07Jan27', 'HKG 자격 유지를 위한 비행 배정'))), []);
});
test('메모가 없거나 다른 메모면 YNJ 도 스왑할 수 있다', () => {
  assert.deepEqual(locked(page([...ynj, ...other], '')), []);
  assert.deepEqual(locked(page([...ynj, ...other], note('04Jan27', 'YNJ 공항 공사 안내'))), []);
});
test('메모가 여러 개면 자격 유지 메모의 날짜를 쓴다', () => {
  const html = page([...ynj, ...other], `${note('07Jan27', 'CJU 브리핑 장소 변경')}</tr><tr>${note('04Jan27', 'YNJ 자격 유지를 위한 비행 배정')}`);
  assert.deepEqual(locked(html), [4]);
});
test('레이오버는 묶음 전체를 잠근다', () => {
  const html = page([flight('Mon 04 Jan', 'F2903', '2903', 'ICN', 'CEB'), flight('Tue 05 Jan', 'F2903', '2904', 'CEB', 'ICN')], note('04Jan27', 'CEB 자격 유지를 위한 비행 배정'));
  assert.deepEqual(locked(html), [4, 5]);
});

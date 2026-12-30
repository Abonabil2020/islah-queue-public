'use strict';
// كل البيانات هنا وهمية، ولا يوجد أي اتصال بقاعدة البيانات أو بالإنترنت.
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../transfer-view.js');

const MINUTE = 60 * 1000;
const AT = 1_800_000_000_000; // وقت نقل ثابت، فلا تعتمد الاختبارات على ساعة الجهاز
const PERIOD = 'fake-period-1';

const transfer = (from, to, extra = {}) => ({
  id: 'fake-transfer-000001', from, to, periodId: PERIOD, at: AT,
  doctor: 'طبيب تجريبي', clinicName: 'عيادة تجريبية', ...extra
});
const working = (periodId = PERIOD, extra = {}) => ({
  status: 'active', periodId, updatedAt: AT, doctor: 'طبيب تجريبي', current: 5, ...extra
});
const vacated = move => ({status: 'idle', updatedAt: move.at, transferOut: move});
const arrived = move => working(move.periodId, {transferIn: move});
const movedFeed = move => ({[move.from]: vacated(move), [move.to]: arrived(move)});
const follow = (rooms, pins, feed) => {
  const result = T.resolveFollowing(rooms, pins, feed);
  return {rooms: result.rooms, pins: {...result.pins}};
};

test('عيادة انتقلت إلى حجرة أخرى', async t => {
  const move = transfer('301', '104');
  const feed = movedFeed(move);

  await t.test('المتابعة تنتقل مع العيادة إلى الحجرة الجديدة', () => {
    assert.deepEqual(follow(['301'], {301: PERIOD}, feed), {rooms: ['104'], pins: {104: PERIOD}});
  });

  await t.test('من اختار الحجرة القديمة بعد النقل يتابع الحجرة الجديدة', () => {
    assert.deepEqual(follow(['301'], {}, feed), {rooms: ['104'], pins: {104: PERIOD}});
  });

  await t.test('المتابعة تنتقل حتى لو بدأت عيادة أخرى في الحجرة القديمة', () => {
    const reused = {...feed, 301: working('fake-period-2')};
    assert.deepEqual(follow(['301'], {301: PERIOD}, reused).rooms, ['104']);
  });

  await t.test('نقلتان متتاليتان توصلان إلى آخر حجرة', () => {
    const second = transfer('104', '308', {id: 'fake-transfer-000002', at: AT + MINUTE});
    const chain = {301: vacated(move), ...movedFeed(second)};
    assert.deepEqual(follow(['301'], {301: PERIOD}, chain).rooms, ['308']);
    assert.equal(T.notices(chain[301], '301', AT + MINUTE, chain).out.to, '308');
  });

  await t.test('عند وجود وجهتين محتملتين تبقى المتابعة على الحجرة القديمة', () => {
    const ambiguous = {...feed, 308: arrived(transfer('301', '308', {id: 'fake-transfer-000002'}))};
    assert.deepEqual(follow(['301'], {301: PERIOD}, ambiguous).rooms, ['301']);
  });

  await t.test('النقل يُرصد مرة واحدة، وفقط عند وصول بيانات الحجرتين', () => {
    const before = {301: working()};
    const first = T.changes(before, feed, AT);
    assert.deepEqual(first.moved, [move]);
    assert.deepEqual([...first.skip].sort(), ['104', '301']);
    assert.deepEqual(T.changes(feed, feed, AT).moved, []);
    assert.deepEqual(T.changes(before, {104: feed[104]}, AT).moved, []);
  });

  await t.test('إغلاق الحجز المنقول مع العيادة لا يُعد إغلاقًا جديدًا', () => {
    const closed = {closed: true, updatedAt: AT - MINUTE};
    assert.equal(T.movedBooking({301: closed}, {104: closed}, '104'), true);
    assert.equal(T.movedBooking({}, {104: closed}, '104'), false);
  });
});

test('إشعار النقل يظهر لمدة 20 دقيقة فقط', async t => {
  const move = transfer('301', '104');
  const feed = movedFeed(move);
  const at = now => ({
    out: T.notices(feed[301], '301', now, feed).out,
    inc: T.notices(feed[104], '104', now, feed).inc
  });

  await t.test('يظهر في الحجرتين لحظة النقل', () => {
    assert.deepEqual(at(AT), {out: move, inc: move});
  });
  await t.test('يبقى ظاهرًا حتى آخر لحظة قبل 20 دقيقة', () => {
    assert.deepEqual(at(AT + 20 * MINUTE - 1), {out: move, inc: move});
  });
  await t.test('يختفي عند تمام 20 دقيقة', () => {
    assert.deepEqual(at(AT + 20 * MINUTE), {out: null, inc: null});
  });
  await t.test('المتابعة تنتقل حتى بعد اختفاء الإشعار', () => {
    // نقل قديم جدًا بالنسبة إلى ساعة الجهاز الفعلية
    const old = movedFeed(transfer('301', '104', {at: 1_000_000}));
    assert.deepEqual(follow(['301'], {301: PERIOD}, old).rooms, ['104']);
  });
});

test('عيادة لم تنتقل', async t => {
  await t.test('لا إشعار ولا تغيير في المتابعة', () => {
    const feed = {301: working()};
    assert.deepEqual(T.notices(feed[301], '301', AT, feed), {out: null, inc: null});
    assert.deepEqual(follow(['301'], {301: PERIOD}, feed), {rooms: ['301'], pins: {301: PERIOD}});
    const result = T.changes(feed, feed, AT);
    assert.deepEqual(result.moved, []);
    assert.equal(result.skip.size, 0);
  });

  await t.test('تطابق اسم الطبيب في حجرتين لا يُعد نقلًا', () => {
    const feed = {301: {status: 'idle', updatedAt: AT}, 104: working('fake-period-2')};
    assert.deepEqual(follow(['301'], {301: PERIOD}, feed).rooms, ['301']);
  });

  await t.test('نقل عيادة أخرى لا يؤثر على المتابعة', () => {
    const other = transfer('303', '104', {periodId: 'fake-period-2'});
    const feed = {301: working(), ...movedFeed(other)};
    assert.deepEqual(follow(['301'], {301: PERIOD}, feed).rooms, ['301']);
    assert.deepEqual(T.notices(feed[301], '301', AT, feed), {out: null, inc: null});
  });
});

// 試算失敗是不是設定檔的錯、要通知誰、修好後要不要改用新版（步驟 8 8-h，設計 A-159 R-1、R-2）。執行：node --test
// 規則：CALC-09、PERM-04、NFR-01。全部用虛構資料。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { configFailureRows, isConfigError, shouldUpgrade } from './config-failure.js'

const badFormula = { reason: '引用了還沒定義的代碼', sheet: '計價項目', row: 4, code: 'x', problems: [{ sheet: '計價項目', row: 4 }] }
const onlyMissing = { reason: '欄位「數量」需求單沒有填', sheet: '需求欄位', row: 2, code: 'qty', problems: [{ sheet: '需求欄位' }] }
const both = { ...onlyMissing, problems: [{ sheet: '需求欄位' }, { sheet: '試算參數' }] }

test('設定檔錯誤＝任何一個問題不在「需求欄位」；只缺資料不算（CALC-09）', () => {
  assert.equal(isConfigError(badFormula), true)
  assert.equal(isConfigError(both), true, '缺欄位排在前面，後面的參數錯誤也要算')
  assert.equal(isConfigError({ reason: '設定檔沒有計價項目', sheet: '計價項目', problems: [] }), true)
  assert.equal(isConfigError(onlyMissing), false)
  assert.equal(isConfigError(null), false)
})

const data = (over = {}) => ({
  cases: [{ id: 'c1', case_no: 'T-1', customer_name: '甲客戶' }],
  calcs: [{ case_id: 'c1', status: 'failed', industry_config_id: 'g1', error: badFormula }],
  configs: [{ id: 'g1', config_name: '示範設定', version_no: 2, imported_by_person_id: 'm1' }],
  people: [{ id: 'm1', system_role: 'manager', active: true }, { id: 'm2', system_role: 'manager', active: true }],
  ...over,
})

test('匯入這一版的業務主管看得到；別的主管看不到（CALC-09、PERM-04）', () => {
  assert.deepEqual(configFailureRows(data(), 'm1'), [{ case_no: 'T-1', customer_name: '甲客戶', config: '示範設定 v2', where: '計價項目第 4 列 x', reason: '引用了還沒定義的代碼' }])
  assert.deepEqual(configFailureRows(data(), 'm2'), [])
})

test('匯入者空的、停用或已不是主管：這家每位業務主管都看得到', () => {
  for (const people of [[{ id: 'm1', system_role: 'manager', active: false }], [{ id: 'm1', system_role: 'sales', active: true }], []]) {
    assert.equal(configFailureRows(data({ people }), 'm2').length, 1)
  }
  const noImporter = data({ configs: [{ id: 'g1', config_name: '示範設定', version_no: 2, imported_by_person_id: null }] })
  assert.equal(configFailureRows(noImporter, 'm2').length, 1)
})

test('只看每案最新一次試算；之後成功或只缺資料就消失', () => {
  const calcs = data().calcs
  assert.equal(configFailureRows(data({ calcs: [{ case_id: 'c1', status: 'ok', industry_config_id: 'g1' }, ...calcs] }), 'm1').length, 0)
  assert.equal(configFailureRows(data({ calcs: [{ case_id: 'c1', status: 'failed', industry_config_id: 'g1', error: onlyMissing }, ...calcs] }), 'm1').length, 0)
  assert.equal(configFailureRows(data({ cases: [] }), 'm1').length, 0, '結案的案件不在清單裡')
})

test('修好重新匯入後：只有卡住的案件改用生效版（CALC-09、NFR-01）', () => {
  const calc = { status: 'failed', industry_config_id: 'g1', error: badFormula }
  assert.equal(shouldUpgrade({ calc, boundId: 'g1', activeId: 'g2' }), true)
  assert.equal(shouldUpgrade({ calc, boundId: 'g1', activeId: 'g1' }), false, '還沒有新版')
  assert.equal(shouldUpgrade({ calc, boundId: 'g1', activeId: null }), false)
  assert.equal(shouldUpgrade({ calc: { status: 'ok', industry_config_id: 'g1' }, boundId: 'g1', activeId: 'g2' }), false, '算成功過的不換版')
  assert.equal(shouldUpgrade({ calc: { ...calc, error: onlyMissing }, boundId: 'g1', activeId: 'g2' }), false)
  assert.equal(shouldUpgrade({ calc, boundId: 'g0', activeId: 'g2' }), false, '失敗時用的不是現在綁的版本')
  assert.equal(shouldUpgrade({ calc: null, boundId: 'g1', activeId: 'g2' }), false)
})

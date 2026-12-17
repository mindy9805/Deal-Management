// 測試用的虛構設定檔：花店。欄位代碼、維度、說明寫法都和三家真的設定不同（INV-5、AC-3）。只給測試用。
export const FICTION = {
  fields: [
    { code: 'shop', name: '店名', dimension: '基本', type: '文字', unit: '', options: '', required: true, lead_key: '', note: '' },
    { code: 'boss', name: '聯絡人', dimension: '基本', type: '文字', unit: '', options: '', required: true, lead_key: '窗口', note: '' },
    { code: 'when', name: '送達日', dimension: '日程', type: '日期', unit: '', options: '', required: true, lead_key: '啟動時間', note: '' },
    { code: 'money', name: '預算', dimension: '錢', type: '數字', unit: '元', options: '', required: true, lead_key: '預算', note: '' },
    { code: 'kind', name: '花種', dimension: '內容', type: '選項', unit: '', options: '玫瑰／百合／向日葵', required: true, lead_key: '', note: '' },
    { code: 'ship', name: '運送方式', dimension: '內容', type: '選項', unit: '', options: '自取／宅配／兩者', required: true, lead_key: '', note: '' },
    { code: 'stems_a', name: '自取數量', dimension: '數量', type: '數字', unit: '束', options: '', required: true, lead_key: '', note: 'ship == "宅配" 時填 0' },
    { code: 'stems_b', name: '宅配數量', dimension: '數量', type: '數字', unit: '束', options: '', required: true, lead_key: '', note: 'ship == "自取" 時填 0' },
    { code: 'vase', name: '附花瓶', dimension: '內容', type: '是否', unit: '', options: '是／否', required: true, lead_key: '', note: '' },
    { code: 'cards', name: '卡片張數', dimension: '內容', type: '數字', unit: '張', options: '', required: false, lead_key: '', note: '未提及填 1' },
    { code: 'area', name: '展示面積', dimension: '內容', type: '數字', unit: '坪', options: '', required: false, lead_key: '', note: '1 坪 ≈ 3.3058 平方公尺，四捨五入到整數坪' },
    { code: 'weird', name: '亂寫的說明', dimension: '內容', type: '文字', unit: '', options: '', required: false, lead_key: '', note: '看情況再說，大概填個 5 吧' },
  ],
  derived: [
    { code: 'stems_total', name: '總束數（自取＋宅配）', formula: 'stems_a + stems_b' },
    { code: 'price', name: '單價', formula: 'if(kind=="玫瑰", 120, 80)' },
  ],
  items: [{ code: 'i1', name: '花費', category: '花', formula: 'stems_total * price' }],
  scope: [{ item: '花瓶', condition: 'vase == "是"', when_true: '包含', when_false: '不包含' }],
}

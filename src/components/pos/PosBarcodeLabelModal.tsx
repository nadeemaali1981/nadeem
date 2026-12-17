'use client';
import React, { useState, useEffect } from 'react';
import type { PosLang } from '@/lib/posTypes';
import { getPosText } from '@/lib/posI18n';

export interface BarcodeLabelTarget {
  variant_id: number;
  product_name: string;
  model_code: string;
  color: string;
  size: string;
  sku: string;
  barcode: string;
  sale_price: number;
  discount_percent: number;
  stock_qty: number;
}

interface PosBarcodeLabelModalProps {
  items: BarcodeLabelTarget[];
  lang: PosLang;
  companyName: string;
  currencySymbol: string;
  onClose: () => void;
}

// Pure TypeScript Code 128B Barcode Table (ISO/IEC 15417) — crisp vector SVG scannable by any laser/2D scanner
const CODE128_PATTERNS: string[] = [
  '11011001100','11001101100','11001100110','10010011000','10010001100','10001001100','10011001000','10011000100','10001100100','11001001000',
  '11001000100','11000100100','10110011100','10011011100','10011001110','10111001100','10011101100','10011100110','11001110010','11001011100',
  '11001001110','11011100100','11001110100','11101101110','11101001100','11100101100','11100100110','11101100100','11100110100','11100110010',
  '11011011000','11011000110','11000110110','10100011000','10001011000','10001000110','10110001000','10001101000','10001100010','11010001000',
  '11000101000','11000100010','10110111000','10110001110','10001101110','10111011000','10111000110','10001110110','11101110110','11010001110',
  '11000101110','11011101000','11011100010','11011101110','11101011000','11101000110','11100010110','11101101000','11101100010','11100011010',
  '11101111010','11001000010','11110001010','10100110000','10100001100','10010110000','10010000110','10000101100','10000100110','10110010000',
  '10110000100','10011010000','10011000010','10000110100','10000110010','11000010010','11001010000','11110111010','11000010100','10001111010',
  '10100111100','10010111100','10010011110','10111100100','10011110100','10011110010','11110100100','11110010100','11110010010','11011011110',
  '11011110110','11110110110','10101111000','10100011110','10001011110','10111101000','10111100010','11110101000','11110100010','10111011110',
  '10111101110','11101011110','11110101110','11010000100','11010010000','11010011100','1100011101011'
];

function encodeCode128B(rawText: string): string {
  // Keep ASCII printable chars 32..126; fallback to SKU/digits if non-ASCII
  const clean = String(rawText || '')
    .split('')
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 32 && code <= 126;
    })
    .join('') || '00000000';

  const START_B = 104;
  const STOP = 106;
  const codes: number[] = [START_B];
  let checksum = START_B;

  for (let i = 0; i < clean.length; i++) {
    const val = clean.charCodeAt(i) - 32;
    codes.push(val);
    checksum += val * (i + 1);
  }
  codes.push(checksum % 103);
  codes.push(STOP);

  return codes.map((c) => CODE128_PATTERNS[c] || '').join('');
}

function buildBarcodeSvgHtml(codeText: string, heightPx = 30): string {
  const bits = encodeCode128B(codeText);
  const quiet = 6;
  const totalWidth = bits.length + quiet * 2;
  let rects = '';
  let i = 0;
  while (i < bits.length) {
    if (bits[i] === '1') {
      let len = 1;
      while (i + len < bits.length && bits[i + len] === '1') len++;
      rects += `<rect x="${quiet + i}" y="0" width="${len}" height="${heightPx}" fill="#000" />`;
      i += len;
    } else {
      i++;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalWidth} ${heightPx}" preserveAspectRatio="none" style="width:100%; height:${heightPx}px; display:block;">${rects}</svg>`;
}

function fmt(val: number): string {
  return (Number(val) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function PosBarcodeLabelModal({
  items,
  lang,
  companyName,
  currencySymbol,
  onClose
}: PosBarcodeLabelModalProps) {
  const t = getPosText(lang);
  const isAr = lang === 'ar';
  const [copies, setCopies] = useState<Record<number, number>>({});

  useEffect(() => {
    const init: Record<number, number> = {};
    for (const it of items) {
      init[it.variant_id] = 1;
    }
    setCopies(init);
  }, [items]);

  if (!items || items.length === 0) return null;

  const totalLabels = items.reduce((acc, it) => acc + Math.max(0, copies[it.variant_id] ?? 1), 0);

  const handlePrintLabels = () => {
    if (totalLabels === 0) return;

    const labelsHtmlParts: string[] = [];
    for (const it of items) {
      const count = Math.max(0, copies[it.variant_id] ?? 1);
      const codeStr = (it.barcode || it.sku || String(it.variant_id)).trim();
      const netPrice =
        it.discount_percent > 0
          ? Math.round(it.sale_price * (1 - it.discount_percent / 100) * 100) / 100
          : it.sale_price;
      const svg = buildBarcodeSvgHtml(codeStr, 26);

      const singleLabel = `
        <div class="label-40x25">
          <div class="lbl-top">
            <span class="lbl-store">${companyName}</span>
            <span class="lbl-price">${fmt(netPrice)} ${currencySymbol}</span>
          </div>
          <div class="lbl-name">${it.product_name}</div>
          <div class="lbl-meta">${it.color || '-'} • ${isAr ? 'مقاس' : 'Size'}: <b>${it.size || '-'}</b></div>
          <div class="lbl-bars">${svg}</div>
          <div class="lbl-code">${codeStr}</div>
        </div>
      `;
      for (let k = 0; k < count; k++) {
        labelsHtmlParts.push(singleLabel);
      }
    }

    const html = `<!DOCTYPE html>
<html lang="${lang}" dir="${isAr ? 'rtl' : 'ltr'}">
<head>
  <meta charset="utf-8" />
  <title>Barcode Labels 40x25mm</title>
  <style>
    @page {
      size: 40mm 25mm;
      margin: 0;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 0;
      font-family: 'Segoe UI', Tahoma, Arial, sans-serif;
      background: #fff;
      color: #000;
    }
    .label-40x25 {
      width: 40mm;
      height: 25mm;
      padding: 1.2mm 1.6mm;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      overflow: hidden;
      page-break-after: always;
      break-after: page;
    }
    .label-40x25:last-child {
      page-break-after: auto;
      break-after: auto;
    }
    .lbl-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 6.5pt;
      font-weight: 900;
      border-bottom: 0.4pt solid #000;
      padding-bottom: 0.5mm;
    }
    .lbl-store {
      max-width: 22mm;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .lbl-price {
      font-size: 7.5pt;
      font-weight: 900;
    }
    .lbl-name {
      font-size: 6.5pt;
      font-weight: 800;
      text-align: center;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      line-height: 1.15;
    }
    .lbl-meta {
      font-size: 6pt;
      text-align: center;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      line-height: 1.1;
    }
    .lbl-bars {
      width: 100%;
      padding: 0 0.5mm;
      line-height: 0;
    }
    .lbl-code {
      font-family: monospace;
      font-size: 6pt;
      font-weight: 700;
      text-align: center;
      letter-spacing: 0.5px;
      line-height: 1;
    }
  </style>
</head>
<body>${labelsHtmlParts.join('')}</body>
</html>`;

    const win = window.open('', '_blank', 'width=420,height=520');
    if (!win) {
      alert(isAr ? 'يرجى السماح بالنوافذ المنبثقة لطباعة الملصقات' : 'Please allow popups to print labels');
      return;
    }
    win.document.open();
    win.document.write(html);
    win.document.close();
    win.focus();
    setTimeout(() => {
      win.print();
    }, 220);
  };

  const firstItem = items[0];
  const previewCode = (firstItem.barcode || firstItem.sku || String(firstItem.variant_id)).trim();
  const previewNetPrice =
    firstItem.discount_percent > 0
      ? Math.round(firstItem.sale_price * (1 - firstItem.discount_percent / 100) * 100) / 100
      : firstItem.sale_price;

  return (
    <div
      dir={isAr ? 'rtl' : 'ltr'}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(15, 23, 42, 0.6)',
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1rem'
      }}
      onClick={onClose}
    >
      <div
        style={{
          background: '#fff',
          borderRadius: '14px',
          width: '620px',
          maxWidth: '96vw',
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          boxShadow: '0 24px 60px rgba(15,23,42,0.35)'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ padding: '0.8rem 1rem', background: '#0f172a', color: '#fff', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ fontWeight: 900, fontSize: '0.96rem' }}>
            🏷️ {isAr ? 'طباعة ملصقات الباركود الحرارية (40×25mm)' : 'Thermal Barcode Labels (40×25mm)'}
          </div>
          <button type="button" onClick={onClose} style={{ background: 'none', border: 'none', color: '#fff', fontSize: '1.1rem', cursor: 'pointer', fontWeight: 900 }}>
            ✕
          </button>
        </div>

        <div style={{ padding: '1rem', overflowY: 'auto', flex: 1, display: 'grid', gap: '0.9rem' }}>
          {/* Visual 40x25mm Scaled Preview */}
          <div style={{ background: '#f1f5f9', borderRadius: '10px', padding: '0.85rem', textAlign: 'center' }}>
            <div style={{ fontSize: '0.76rem', fontWeight: 700, color: '#475569', marginBottom: '0.5rem' }}>
              {isAr ? 'معاينة شكل الملصق الحراري (40×25 ملم)' : '40×25mm Thermal Label Preview'}
            </div>
            <div
              style={{
                width: '220px',
                height: '138px',
                margin: '0 auto',
                background: '#fff',
                border: '1.5px dashed #64748b',
                borderRadius: '6px',
                padding: '7px 9px',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                boxShadow: '0 4px 12px rgba(0,0,0,0.08)'
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.72rem', fontWeight: 900, borderBottom: '1px solid #0f172a', paddingBottom: '2px' }}>
                <span style={{ maxWidth: '120px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{companyName}</span>
                <span>{fmt(previewNetPrice)} {currencySymbol}</span>
              </div>
              <div style={{ fontSize: '0.74rem', fontWeight: 800, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {firstItem.product_name}
              </div>
              <div style={{ fontSize: '0.68rem', color: '#334155' }}>
                {firstItem.color || '-'} • {isAr ? 'مقاس' : 'Size'}: <b>{firstItem.size || '-'}</b>
              </div>
              <div dangerouslySetInnerHTML={{ __html: buildBarcodeSvgHtml(previewCode, 34) }} />
              <div style={{ fontFamily: 'monospace', fontSize: '0.7rem', fontWeight: 700, letterSpacing: '0.6px' }}>
                {previewCode}
              </div>
            </div>
          </div>

          {/* Copies per variant */}
          <div className="table-responsive">
            <table className="custom-table">
              <thead>
                <tr>
                  <th>{t.item}</th>
                  <th>{t.color} / {t.size}</th>
                  <th>{t.barcode}</th>
                  <th style={{ textAlign: 'center', width: '140px' }}>{isAr ? 'عدد الملصقات' : 'Copies'}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it) => (
                  <tr key={it.variant_id}>
                    <td style={{ fontWeight: 700, fontSize: '0.82rem' }}>{it.product_name}</td>
                    <td style={{ fontSize: '0.8rem' }}>{it.color} / <b>{it.size}</b></td>
                    <td style={{ fontFamily: 'monospace', fontSize: '0.76rem' }}>{it.barcode || it.sku}</td>
                    <td style={{ textAlign: 'center' }}>
                      <div style={{ display: 'inline-flex', gap: '4px', alignItems: 'center' }}>
                        <input
                          type="number"
                          min={0}
                          max={500}
                          className="table-input"
                          style={{ width: '64px', textAlign: 'center', fontWeight: 800 }}
                          value={copies[it.variant_id] ?? 1}
                          onChange={(e) =>
                            setCopies((prev) => ({
                              ...prev,
                              [it.variant_id]: Math.max(0, Math.min(500, parseInt(e.target.value, 10) || 0))
                            }))
                          }
                        />
                        {it.stock_qty > 0 && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            style={{ fontSize: '0.7rem', padding: '2px 6px' }}
                            title={isAr ? 'ضبط العدد على كمية المخزون' : 'Match stock qty'}
                            onClick={() =>
                              setCopies((prev) => ({ ...prev, [it.variant_id]: it.stock_qty }))
                            }
                          >
                            {isAr ? `مخزون (${it.stock_qty})` : `Stock (${it.stock_qty})`}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div style={{ padding: '0.75rem 1rem', borderTop: '1px solid #e2e8f0', background: '#f8fafc', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
            {t.close}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={totalLabels === 0}
            onClick={handlePrintLabels}
            style={{ fontWeight: 800 }}
          >
            🖨️ {isAr ? `طباعة ${totalLabels} ملصق (40×25mm)` : `Print ${totalLabels} Label(s) (40×25mm)`}
          </button>
        </div>
      </div>
    </div>
  );
}

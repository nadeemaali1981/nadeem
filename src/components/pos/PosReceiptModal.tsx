'use client';
import React, { useState } from 'react';
import type { PosLang, PosSale, PosSettings } from '@/lib/posTypes';
import { getPosText } from '@/lib/posI18n';

interface PosReceiptModalProps {
  sale: PosSale | null;
  lang: PosLang;
  companyName: string;
  currencySymbol: string;
  settings: PosSettings;
  onClose: () => void;
}

function fmt(val: number): string {
  return (Number(val) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function PosReceiptModal({
  sale,
  lang,
  companyName,
  currencySymbol,
  settings,
  onClose
}: PosReceiptModalProps) {
  const [format, setFormat] = useState<'80mm' | 'a4'>('80mm');
  if (!sale) return null;

  const t = getPosText(lang);
  const isAr = lang === 'ar';
  const dir = isAr ? 'rtl' : 'ltr';
  const policyText = isAr ? settings.return_policy_ar : settings.return_policy_en;
  const footerText = isAr ? settings.receipt_footer_ar : settings.receipt_footer_en;

  const paymentLabel =
    sale.payment_method === 'cash'
      ? isAr ? 'نقدي' : 'Cash'
      : sale.payment_method === 'card'
        ? isAr ? 'بطاقة / إلكتروني' : 'Card / Electronic'
        : isAr ? 'دفع مختلط (نقدي + بطاقة)' : 'Split (Cash + Card)';

  const handlePrint = () => {
    const isThermal = format === '80mm';
    const itemsRowsHtml = sale.items
      .map(
        (it) => `
        <tr>
          <td style="padding:4px 2px; border-bottom:1px dashed #cbd5e1;">
            <div style="font-weight:700;">${it.product_name}</div>
            <div style="font-size:${isThermal ? '10px' : '11px'}; color:#475569;">${it.color || '-'} / ${it.size || '-'} ${it.sku ? `• ${it.sku}` : ''}</div>
          </td>
          <td style="text-align:center; padding:4px 2px; border-bottom:1px dashed #cbd5e1; font-weight:700;">${it.quantity}</td>
          <td style="text-align:center; padding:4px 2px; border-bottom:1px dashed #cbd5e1;">${fmt(it.unit_price)}</td>
          <td style="text-align:${isAr ? 'left' : 'right'}; padding:4px 2px; border-bottom:1px dashed #cbd5e1; font-weight:800;">${fmt(it.line_total)}</td>
        </tr>
      `
      )
      .join('');

    const html = `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head>
  <meta charset="utf-8" />
  <title>${sale.invoice_number}</title>
  <style>
    @page { size: ${isThermal ? '80mm auto' : 'A4 portrait'}; margin: ${isThermal ? '3mm' : '12mm'}; }
    body {
      font-family: 'Segoe UI', Tahoma, Arial, sans-serif;
      margin: 0;
      padding: ${isThermal ? '4px' : '18px'};
      color: #0f172a;
      background: #fff;
      width: ${isThermal ? '74mm' : '100%'};
      box-sizing: border-box;
      font-size: ${isThermal ? '11.5px' : '13.5px'};
    }
    .center { text-align: center; }
    .line { border-top: 1px dashed #64748b; margin: 8px 0; }
    table { width: 100%; border-collapse: collapse; }
    th { font-size: ${isThermal ? '10.5px' : '12px'}; border-bottom: 1.5px solid #0f172a; padding: 4px 2px; }
    .summary-row { display: flex; justify-content: space-between; margin: 3px 0; }
    .grand { font-size: ${isThermal ? '14px' : '17px'}; font-weight: 900; border-top: 2px solid #0f172a; border-bottom: 2px solid #0f172a; padding: 6px 0; margin: 6px 0; }
    .policy { margin-top: 10px; padding: 6px; border: 1px solid #cbd5e1; border-radius: 6px; font-size: ${isThermal ? '10px' : '11.5px'}; line-height: 1.45; }
  </style>
</head>
<body>
  <div class="center">
    <div style="font-size:${isThermal ? '16px' : '22px'}; font-weight:900;">${companyName}</div>
    ${settings.store_address ? `<div style="font-size:11px; color:#475569;">${settings.store_address}</div>` : ''}
    ${settings.store_phone ? `<div style="font-size:11px; color:#475569;">☎ ${settings.store_phone}</div>` : ''}
    <div style="margin-top:4px; font-weight:700; font-size:${isThermal ? '12px' : '14px'};">${isAr ? 'فاتورة مبيعات' : 'SALES RECEIPT'}</div>
  </div>
  <div class="line"></div>
  <div class="summary-row"><span>${t.invoiceNo}:</span><b>${sale.invoice_number}</b></div>
  <div class="summary-row"><span>${t.date}:</span><span>${sale.sale_date} ${sale.day_name ? `(${sale.day_name})` : ''}</span></div>
  <div class="summary-row"><span>${t.cashier}:</span><span>${sale.cashier_name || '-'}</span></div>
  ${sale.customer_name ? `<div class="summary-row"><span>${t.customer}:</span><span>${sale.customer_name} ${sale.customer_phone ? `(${sale.customer_phone})` : ''}</span></div>` : ''}
  <div class="line"></div>
  <table>
    <thead>
      <tr>
        <th style="text-align:${isAr ? 'right' : 'left'};">${t.item}</th>
        <th style="text-align:center;">${t.qty}</th>
        <th style="text-align:center;">${t.price}</th>
        <th style="text-align:${isAr ? 'left' : 'right'};">${t.total}</th>
      </tr>
    </thead>
    <tbody>${itemsRowsHtml}</tbody>
  </table>
  <div class="line"></div>
  <div class="summary-row"><span>${t.subtotal}:</span><span>${fmt(sale.subtotal)} ${currencySymbol}</span></div>
  ${sale.item_discount_total > 0 ? `<div class="summary-row"><span>${t.itemsDiscount}:</span><span>-${fmt(sale.item_discount_total)} ${currencySymbol}</span></div>` : ''}
  ${sale.invoice_discount_amount > 0 ? `<div class="summary-row"><span>${t.invoiceDiscount}:</span><span>-${fmt(sale.invoice_discount_amount)} ${currencySymbol}</span></div>` : ''}
  ${sale.tax_amount > 0 ? `<div class="summary-row"><span>${t.tax} (${sale.tax_rate}%):</span><span>${fmt(sale.tax_amount)} ${currencySymbol}</span></div>` : ''}
  <div class="summary-row grand"><span>${t.grandTotal}:</span><span>${fmt(sale.total_amount)} ${currencySymbol}</span></div>
  <div class="summary-row"><span>${t.paymentMethod}:</span><b>${paymentLabel}</b></div>
  ${sale.paid_cash > 0 ? `<div class="summary-row"><span>${t.paidCash}:</span><span>${fmt(sale.paid_cash)} ${currencySymbol}</span></div>` : ''}
  ${sale.paid_card > 0 ? `<div class="summary-row"><span>${t.paidCard}:</span><span>${fmt(sale.paid_card)} ${currencySymbol}</span></div>` : ''}
  ${sale.change_amount > 0 ? `<div class="summary-row"><span>${t.changeDue}:</span><b>${fmt(sale.change_amount)} ${currencySymbol}</b></div>` : ''}
  ${policyText ? `<div class="policy"><b>${t.policyTitle}:</b><br/>${policyText}</div>` : ''}
  ${footerText ? `<div class="center" style="margin-top:10px; font-weight:700;">${footerText}</div>` : ''}
</body>
</html>`;

    const win = window.open('', '_blank', 'width=480,height=720');
    if (!win) {
      alert(isAr ? 'يرجى السماح بالنوافذ المنبثقة لطباعة الفاتورة' : 'Please allow popups to print receipt');
      return;
    }
    win.document.open();
    win.document.write(html);
    win.document.close();
    win.focus();
    setTimeout(() => {
      win.print();
    }, 250);
  };

  return (
    <div
      dir={dir}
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
          background: '#ffffff',
          borderRadius: '14px',
          width: format === '80mm' ? '400px' : '680px',
          maxWidth: '96vw',
          maxHeight: '92vh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          boxShadow: '0 24px 60px rgba(15, 23, 42, 0.35)'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top bar */}
        <div
          style={{
            padding: '0.75rem 1rem',
            background: '#0f172a',
            color: '#fff',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '0.5rem'
          }}
        >
          <div style={{ fontWeight: 800, fontSize: '0.95rem' }}>
            🧾 {sale.invoice_number}
          </div>
          <div style={{ display: 'flex', gap: '0.35rem' }}>
            <button
              type="button"
              onClick={() => setFormat('80mm')}
              style={{
                padding: '4px 10px',
                borderRadius: '6px',
                border: 'none',
                cursor: 'pointer',
                fontWeight: 700,
                fontSize: '0.78rem',
                background: format === '80mm' ? '#2563eb' : '#334155',
                color: '#fff'
              }}
            >
              {t.receipt80mm}
            </button>
            <button
              type="button"
              onClick={() => setFormat('a4')}
              style={{
                padding: '4px 10px',
                borderRadius: '6px',
                border: 'none',
                cursor: 'pointer',
                fontWeight: 700,
                fontSize: '0.78rem',
                background: format === 'a4' ? '#2563eb' : '#334155',
                color: '#fff'
              }}
            >
              {t.receiptA4}
            </button>
          </div>
        </div>

        {/* Receipt Body Preview */}
        <div style={{ padding: '1rem', overflowY: 'auto', flex: 1, background: '#f8fafc' }}>
          <div
            style={{
              background: '#ffffff',
              border: '1px solid #cbd5e1',
              borderRadius: '10px',
              padding: '1rem',
              margin: '0 auto',
              maxWidth: format === '80mm' ? '320px' : '100%'
            }}
          >
            <div style={{ textAlign: 'center', marginBottom: '0.65rem' }}>
              <div style={{ fontSize: '1.15rem', fontWeight: 900, color: '#0f172a' }}>{companyName}</div>
              {settings.store_address && (
                <div style={{ fontSize: '0.78rem', color: '#64748b' }}>{settings.store_address}</div>
              )}
              {settings.store_phone && (
                <div style={{ fontSize: '0.78rem', color: '#64748b' }}>☎ {settings.store_phone}</div>
              )}
              <div style={{ marginTop: '4px', fontSize: '0.82rem', fontWeight: 800, color: '#1d4ed8' }}>
                {isAr ? 'فاتورة مبيعات ضريبية / نقدية' : 'SALES RECEIPT'}
              </div>
            </div>

            <div style={{ borderTop: '1px dashed #94a3b8', paddingTop: '0.5rem', fontSize: '0.8rem', display: 'grid', gap: '3px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#64748b' }}>{t.invoiceNo}:</span>
                <b>{sale.invoice_number}</b>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#64748b' }}>{t.date}:</span>
                <span>{sale.sale_date} {sale.day_name ? `(${sale.day_name})` : ''}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#64748b' }}>{t.cashier}:</span>
                <span>{sale.cashier_name || '-'}</span>
              </div>
              {sale.customer_name && (
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: '#64748b' }}>{t.customer}:</span>
                  <span>{sale.customer_name}</span>
                </div>
              )}
            </div>

            <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '0.65rem', fontSize: '0.8rem' }}>
              <thead>
                <tr style={{ borderTop: '1.5px solid #0f172a', borderBottom: '1.5px solid #0f172a' }}>
                  <th style={{ textAlign: isAr ? 'right' : 'left', padding: '4px 2px' }}>{t.item}</th>
                  <th style={{ textAlign: 'center', padding: '4px 2px' }}>{t.qty}</th>
                  <th style={{ textAlign: 'center', padding: '4px 2px' }}>{t.price}</th>
                  <th style={{ textAlign: isAr ? 'left' : 'right', padding: '4px 2px' }}>{t.total}</th>
                </tr>
              </thead>
              <tbody>
                {sale.items.map((it) => (
                  <tr key={it.id} style={{ borderBottom: '1px dashed #e2e8f0' }}>
                    <td style={{ padding: '5px 2px' }}>
                      <div style={{ fontWeight: 700 }}>{it.product_name}</div>
                      <div style={{ fontSize: '0.72rem', color: '#64748b' }}>
                        {it.color || '-'} / {it.size || '-'}
                      </div>
                    </td>
                    <td style={{ textAlign: 'center', fontWeight: 700 }}>{it.quantity}</td>
                    <td style={{ textAlign: 'center' }}>{fmt(it.unit_price)}</td>
                    <td style={{ textAlign: isAr ? 'left' : 'right', fontWeight: 800 }}>{fmt(it.line_total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div style={{ borderTop: '1px dashed #94a3b8', marginTop: '0.6rem', paddingTop: '0.5rem', fontSize: '0.82rem', display: 'grid', gap: '4px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>{t.subtotal}:</span>
                <span>{fmt(sale.subtotal)} {currencySymbol}</span>
              </div>
              {sale.item_discount_total > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', color: '#dc2626' }}>
                  <span>{t.itemsDiscount}:</span>
                  <span>-{fmt(sale.item_discount_total)} {currencySymbol}</span>
                </div>
              )}
              {sale.invoice_discount_amount > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', color: '#dc2626' }}>
                  <span>{t.invoiceDiscount}:</span>
                  <span>-{fmt(sale.invoice_discount_amount)} {currencySymbol}</span>
                </div>
              )}
              {sale.tax_amount > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>{t.tax} ({sale.tax_rate}%):</span>
                  <span>{fmt(sale.tax_amount)} {currencySymbol}</span>
                </div>
              )}
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: '1rem',
                  fontWeight: 900,
                  color: '#0f172a',
                  borderTop: '2px solid #0f172a',
                  borderBottom: '2px solid #0f172a',
                  padding: '5px 0',
                  margin: '4px 0'
                }}
              >
                <span>{t.grandTotal}:</span>
                <span>{fmt(sale.total_amount)} {currencySymbol}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>{t.paymentMethod}:</span>
                <b>{paymentLabel}</b>
              </div>
              {sale.paid_cash > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>{t.paidCash}:</span>
                  <span>{fmt(sale.paid_cash)} {currencySymbol}</span>
                </div>
              )}
              {sale.paid_card > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>{t.paidCard}:</span>
                  <span>{fmt(sale.paid_card)} {currencySymbol}</span>
                </div>
              )}
              {sale.change_amount > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', color: '#059669', fontWeight: 800 }}>
                  <span>{t.changeDue}:</span>
                  <span>{fmt(sale.change_amount)} {currencySymbol}</span>
                </div>
              )}
            </div>

            {policyText && (
              <div
                style={{
                  marginTop: '0.65rem',
                  padding: '0.5rem',
                  background: '#f8fafc',
                  border: '1px solid #cbd5e1',
                  borderRadius: '6px',
                  fontSize: '0.73rem',
                  color: '#334155',
                  lineHeight: 1.5
                }}
              >
                <b>{t.policyTitle}:</b>
                <div>{policyText}</div>
              </div>
            )}

            {footerText && (
              <div style={{ textAlign: 'center', marginTop: '0.6rem', fontWeight: 700, fontSize: '0.8rem', color: '#1e293b' }}>
                {footerText}
              </div>
            )}
          </div>
        </div>

        {/* Footer actions */}
        <div
          style={{
            padding: '0.75rem 1rem',
            background: '#ffffff',
            borderTop: '1px solid #e2e8f0',
            display: 'flex',
            justifyContent: 'space-between',
            gap: '0.5rem'
          }}
        >
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
            {t.close}
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={handlePrint} style={{ fontWeight: 800 }}>
            🖨️ {t.printNow} ({format === '80mm' ? '80mm' : 'A4'})
          </button>
        </div>
      </div>
    </div>
  );
}

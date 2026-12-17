'use client';
import React, { useState, useMemo } from 'react';
import type { PosCustomer, PosLang, PosSale } from '@/lib/posTypes';
import { getPosText } from '@/lib/posI18n';

interface PosCustomersTabProps {
  lang: PosLang;
  customers: PosCustomer[];
  currencySymbol: string;
  onCustomerCreated: (cust: PosCustomer) => void;
  onOpenReceipt: (sale: PosSale) => void;
}

function fmt(val: number): string {
  return (Number(val) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function PosCustomersTab({
  lang,
  customers,
  currencySymbol,
  onCustomerCreated,
  onOpenReceipt
}: PosCustomersTabProps) {
  const t = getPosText(lang);
  const isAr = lang === 'ar';

  const [search, setSearch] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [saving, setSaving] = useState(false);

  const [selectedCustomer, setSelectedCustomer] = useState<PosCustomer | null>(null);
  const [history, setHistory] = useState<PosSale[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return customers;
    return customers.filter(
      (c) => c.name.toLowerCase().includes(q) || c.phone.toLowerCase().includes(q)
    );
  }, [customers, search]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      const res = await fetch('/api/pos/customers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), phone: phone.trim(), address: address.trim() })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data?.error || 'Error');
      onCustomerCreated(data.customer);
      setName('');
      setPhone('');
      setAddress('');
    } finally {
      setSaving(false);
    }
  };

  const viewHistory = async (cust: PosCustomer) => {
    setSelectedCustomer(cust);
    setLoadingHistory(true);
    try {
      const res = await fetch(`/api/pos/customers/${cust.id}/history`);
      const data = await res.json();
      if (res.ok && Array.isArray(data.sales)) {
        setHistory(data.sales);
      } else {
        setHistory([]);
      }
    } finally {
      setLoadingHistory(false);
    }
  };

  return (
    <div style={{ display: 'grid', gridTemplateColumns: selectedCustomer ? '1.15fr 1fr' : '1fr', gap: '0.85rem' }}>
      <div className="card" style={{ padding: '0.9rem', marginBottom: 0 }}>
        <div style={{ fontWeight: 900, fontSize: '1rem', color: '#0f172a', marginBottom: '0.7rem' }}>
          👥 {t.customersTitle} ({customers.length})
        </div>

        {/* Add customer inline form */}
        <form
          onSubmit={handleAdd}
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr 1fr auto',
            gap: '0.45rem',
            marginBottom: '0.75rem',
            padding: '0.65rem',
            background: '#f8fafc',
            borderRadius: '10px',
            border: '1px solid #e2e8f0'
          }}
        >
          <input type="text" required className="form-input" placeholder={t.customerName} value={name} onChange={(e) => setName(e.target.value)} />
          <input type="text" className="form-input" placeholder={t.customerPhone} value={phone} onChange={(e) => setPhone(e.target.value)} />
          <input type="text" className="form-input" placeholder={t.customerAddress} value={address} onChange={(e) => setAddress(e.target.value)} />
          <button type="submit" className="btn btn-primary btn-sm" disabled={saving} style={{ fontWeight: 800 }}>
            {saving ? t.processing : t.addCustomerBtn}
          </button>
        </form>

        <input
          type="text"
          className="form-input"
          placeholder={isAr ? '🔍 ابحث باسم العميل أو رقم الهاتف...' : '🔍 Search customer name or phone...'}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ width: '100%', height: '36px', marginBottom: '0.65rem' }}
        />

        <div className="table-responsive">
          <table className="custom-table">
            <thead>
              <tr>
                <th>{t.customerName}</th>
                <th>{t.customerPhone}</th>
                <th style={{ textAlign: 'center' }}>{t.ordersCount}</th>
                <th style={{ textAlign: 'center' }}>{t.totalSpent}</th>
                <th style={{ textAlign: 'center' }}>{t.actions}</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', padding: '1.5rem', color: '#64748b' }}>
                    {t.noData}
                  </td>
                </tr>
              ) : (
                filtered.map((c) => (
                  <tr key={c.id}>
                    <td style={{ fontWeight: 800 }}>{c.name}</td>
                    <td style={{ direction: 'ltr', textAlign: 'center' }}>{c.phone || '-'}</td>
                    <td style={{ textAlign: 'center', fontWeight: 700 }}>{c.total_orders}</td>
                    <td style={{ textAlign: 'center', fontWeight: 800, color: '#059669' }}>
                      {fmt(c.total_spent)} {currencySymbol}
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => viewHistory(c)}>
                        🧾 {t.purchaseHistory}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Customer Purchase History Drawer */}
      {selectedCustomer && (
        <div className="card" style={{ padding: '0.9rem', marginBottom: 0, border: '1.5px solid #93c5fd' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.65rem' }}>
            <div>
              <div style={{ fontWeight: 900, fontSize: '1rem', color: '#1e3a8a' }}>{selectedCustomer.name}</div>
              <div style={{ fontSize: '0.78rem', color: '#64748b' }}>{selectedCustomer.phone} {selectedCustomer.address ? `• ${selectedCustomer.address}` : ''}</div>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSelectedCustomer(null)}>✕</button>
          </div>

          {loadingHistory ? (
            <div style={{ textAlign: 'center', padding: '1.5rem', color: '#64748b' }}>{t.processing}</div>
          ) : history.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '1.5rem', color: '#64748b' }}>{t.noData}</div>
          ) : (
            <div style={{ display: 'grid', gap: '0.5rem', maxHeight: '60vh', overflowY: 'auto' }}>
              {history.map((s) => (
                <div
                  key={s.id}
                  style={{
                    border: '1px solid #e2e8f0',
                    borderRadius: '10px',
                    padding: '0.65rem',
                    background: '#f8fafc'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
                    <b style={{ color: '#1d4ed8' }}>{s.invoice_number}</b>
                    <span style={{ fontSize: '0.78rem', color: '#64748b' }}>{s.sale_date}</span>
                  </div>
                  <div style={{ fontSize: '0.78rem', color: '#334155', marginBottom: '0.4rem' }}>
                    {s.items.map((it) => `${it.product_name} (${it.color}/${it.size}) ×${it.quantity}`).join(' • ')}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <b style={{ color: '#059669' }}>{fmt(s.total_amount)} {currencySymbol}</b>
                    <button type="button" className="btn btn-secondary btn-sm" style={{ fontSize: '0.74rem' }} onClick={() => onOpenReceipt(s)}>
                      🖨️ {t.printNow}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

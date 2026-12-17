export type ErpPageKey =
  | 'daily'
  | 'pos'
  | 'sales'
  | 'expenses'
  | 'suppliers'
  | 'employees'
  | 'receivables'
  | 'checks'
  | 'banks'
  | 'partners'
  | 'investments'
  | 'imports'
  | 'profit-loss'
  | 'accounts'
  | 'settings'
  | 'system-commands';

export type ErpRoleKey = 'owner' | 'accountant' | 'cashier' | 'hr_manager' | 'viewer' | 'custom';

export interface ErpActionPermissions {
  can_create_edit: boolean;
  can_delete: boolean;
  can_edit_past_days: boolean;
  can_switch_branches: boolean;
  can_view_reports_summary: boolean;
  can_manage_users: boolean;
}

export interface ErpPermissions {
  pages: ErpPageKey[];
  actions: ErpActionPermissions;
  all_branches: boolean;
  allowed_branch_ids: number[];
}

export interface ErpPageMeta {
  key: ErpPageKey;
  label: string;
  icon: string;
  group: 'operations' | 'finance' | 'admin';
  description: string;
}

export const ALL_ERP_PAGES: ErpPageMeta[] = [
  { key: 'daily', label: 'دفتر اليومية', icon: '📅', group: 'operations', description: 'إدخال ومتابعة الحركات اليومية والمبيعات والمصاريف' },
  { key: 'pos', label: 'نقاط البيع والمخزون (POS)', icon: '🛍️', group: 'operations', description: 'شاشة الكاشير السريعة، إدارة منتجات ومتغيرات الألبسة، المرتجعات والتبديل، والمخزون' },
  { key: 'sales', label: 'المبيعات', icon: '🛒', group: 'operations', description: 'كشف وتحليلات المبيعات اليومية والشهرية' },
  { key: 'expenses', label: 'المصاريف', icon: '💳', group: 'operations', description: 'سجل المصاريف التشغيلية والثابتة وعدد القطع المباعة' },
  { key: 'suppliers', label: 'الموردون', icon: '🚚', group: 'operations', description: 'حسابات وفواتير ودفعات الموردين' },
  { key: 'employees', label: 'الموظفون', icon: '👥', group: 'operations', description: 'ملفات الموظفين، الرواتب، السلف، وكشوفات الدوام' },
  { key: 'receivables', label: 'الذمم', icon: '📦', group: 'finance', description: 'متابعة الذمم المدينة والتحصيلات' },
  { key: 'checks', label: 'الشيكات', icon: '🧾', group: 'finance', description: 'إدارة الشيكات والكمبيالات واستحقاقاتها' },
  { key: 'banks', label: 'البنوك', icon: '🏦', group: 'finance', description: 'حسابات البنوك والإيداعات والتحويلات' },
  { key: 'partners', label: 'الشركاء', icon: '🤝', group: 'finance', description: 'حسابات ومسحوبات وحصص الشركاء' },
  { key: 'investments', label: 'الاستثمار', icon: '📈', group: 'finance', description: 'متابعة الاستثمارات والأصول' },
  { key: 'imports', label: 'إدارة الواردات', icon: '🚢', group: 'finance', description: 'الشحنات والجمارك وتكاليف الاستيراد' },
  { key: 'profit-loss', label: 'الأرباح والخسائر', icon: '📊', group: 'finance', description: 'قائمة الدخل والتقارير الختامية والمقارنات' },
  { key: 'accounts', label: 'دليل الحسابات', icon: '📘', group: 'finance', description: 'شجرة الحسابات والأرصدة المحاسبية' },
  { key: 'settings', label: 'الإعدادات', icon: '⚙️', group: 'admin', description: 'إعدادات النظام، الحضور QR، الفروع، والمستخدمين' },
  { key: 'system-commands', label: 'أوامر بناء النظام', icon: '💻', group: 'admin', description: 'توثيق وأوامر بناء النظام' }
];

export const ALL_ERP_PAGE_KEYS: ErpPageKey[] = ALL_ERP_PAGES.map((p) => p.key);

export interface ErpActionMeta {
  key: keyof ErpActionPermissions;
  label: string;
  icon: string;
  description: string;
  dangerNote?: string;
}

export const ALL_ERP_ACTIONS: ErpActionMeta[] = [
  {
    key: 'can_create_edit',
    label: 'إضافة وتعديل البيانات',
    icon: '✏️',
    description: 'السماح بحفظ القيود وإضافة السجلات وتعديلها (إيقافه يحوّل الحساب إلى عرض فقط)'
  },
  {
    key: 'can_delete',
    label: 'حذف السجلات والحركات',
    icon: '🗑️',
    description: 'السماح بحذف الفواتير والمصاريف والدفعات والأسطر',
    dangerNote: 'يُفضل إيقافه للموظفين لحماية البيانات'
  },
  {
    key: 'can_edit_past_days',
    label: 'تعديل الأيام السابقة باليومية',
    icon: '📆',
    description: 'السماح بتعديل دفاتر اليومية لتواريخ أقدم من اليوم الحالي'
  },
  {
    key: 'can_switch_branches',
    label: 'التبديل بين الفروع والملخص المجمّع',
    icon: '🏢',
    description: 'السماح بالتنقل بين الفروع المسموحة وعرض المقارنات المجمّعة'
  },
  {
    key: 'can_view_reports_summary',
    label: 'الطباعة وPDF والنسخ الاحتياطي',
    icon: '🖨️',
    description: 'السماح بالطباعة وتصدير PDF وتحميل النسخ الاحتياطية'
  },
  {
    key: 'can_manage_users',
    label: 'إدارة المستخدمين وتفويض الصلاحيات',
    icon: '🔐',
    description: 'إضافة مستخدمين وتعديل صلاحياتهم وكلمات مرورهم',
    dangerNote: 'صلاحية إدارية عليا'
  }
];

export interface RoleTemplateMeta {
  key: ErpRoleKey;
  label: string;
  icon: string;
  color: string;
  bg: string;
  description: string;
  permissions: ErpPermissions;
}

export const ROLE_TEMPLATES: RoleTemplateMeta[] = [
  {
    key: 'owner',
    label: 'المالك / مدير عام',
    icon: '👑',
    color: '#92400e',
    bg: '#fef3c7',
    description: 'صلاحية كاملة وغير مقيدة على جميع الصفحات والفروع والمستخدمين',
    permissions: {
      pages: [...ALL_ERP_PAGE_KEYS],
      actions: {
        can_create_edit: true,
        can_delete: true,
        can_edit_past_days: true,
        can_switch_branches: true,
        can_view_reports_summary: true,
        can_manage_users: true
      },
      all_branches: true,
      allowed_branch_ids: []
    }
  },
  {
    key: 'accountant',
    label: 'محاسب',
    icon: '🧮',
    color: '#1e40af',
    bg: '#dbeafe',
    description: 'العمل على اليومية والمبيعات والمصاريف والموردين والبنوك والتقارير بدون حذف أو إدارة مستخدمين',
    permissions: {
      pages: [
        'daily',
        'pos',
        'sales',
        'expenses',
        'suppliers',
        'receivables',
        'checks',
        'banks',
        'imports',
        'profit-loss',
        'accounts'
      ],
      actions: {
        can_create_edit: true,
        can_delete: false,
        can_edit_past_days: true,
        can_switch_branches: true,
        can_view_reports_summary: true,
        can_manage_users: false
      },
      all_branches: true,
      allowed_branch_ids: []
    }
  },
  {
    key: 'cashier',
    label: 'كاشير / مبيعات',
    icon: '🧾',
    color: '#065f46',
    bg: '#dcfce7',
    description: 'إدخال دفتر اليومية ومتابعة المبيعات والمصاريف لليوم الحالي فقط بدون حذف',
    permissions: {
      pages: ['daily', 'pos', 'sales', 'expenses'],
      actions: {
        can_create_edit: true,
        can_delete: false,
        can_edit_past_days: false,
        can_switch_branches: false,
        can_view_reports_summary: false,
        can_manage_users: false
      },
      all_branches: false,
      allowed_branch_ids: []
    }
  },
  {
    key: 'hr_manager',
    label: 'شؤون موظفين ودوام',
    icon: '🪪',
    color: '#6d28d9',
    bg: '#ede9fe',
    description: 'إدارة ملفات الموظفين والدوام والحضور (QR) بدون كشف الحسابات المالية',
    permissions: {
      pages: ['employees', 'settings'],
      actions: {
        can_create_edit: true,
        can_delete: false,
        can_edit_past_days: false,
        can_switch_branches: true,
        can_view_reports_summary: true,
        can_manage_users: false
      },
      all_branches: true,
      allowed_branch_ids: []
    }
  },
  {
    key: 'viewer',
    label: 'مراقب / عرض فقط',
    icon: '👁️',
    color: '#334155',
    bg: '#f1f5f9',
    description: 'استعراض التقارير والصفحات للقراءة فقط بدون أي تعديل أو حذف',
    permissions: {
      pages: ['daily', 'sales', 'expenses', 'profit-loss'],
      actions: {
        can_create_edit: false,
        can_delete: false,
        can_edit_past_days: false,
        can_switch_branches: true,
        can_view_reports_summary: true,
        can_manage_users: false
      },
      all_branches: true,
      allowed_branch_ids: []
    }
  },
  {
    key: 'custom',
    label: 'صلاحيات مخصصة',
    icon: '🎛️',
    color: '#0f766e',
    bg: '#ccfbf1',
    description: 'تحديد يدوي كامل لكل صفحة ولكل قيد ولكل فرع',
    permissions: {
      pages: ['daily'],
      actions: {
        can_create_edit: true,
        can_delete: false,
        can_edit_past_days: false,
        can_switch_branches: false,
        can_view_reports_summary: false,
        can_manage_users: false
      },
      all_branches: true,
      allowed_branch_ids: []
    }
  }
];

export function getRoleTemplate(role: string): RoleTemplateMeta {
  return ROLE_TEMPLATES.find((r) => r.key === role) || ROLE_TEMPLATES[ROLE_TEMPLATES.length - 1];
}

export function normalizePermissions(raw: any, role: ErpRoleKey = 'custom'): ErpPermissions {
  if (role === 'owner') {
    return {
      pages: [...ALL_ERP_PAGE_KEYS],
      actions: {
        can_create_edit: true,
        can_delete: true,
        can_edit_past_days: true,
        can_switch_branches: true,
        can_view_reports_summary: true,
        can_manage_users: true
      },
      all_branches: true,
      allowed_branch_ids: []
    };
  }

  let obj = raw;
  if (typeof obj === 'string') {
    try {
      obj = JSON.parse(obj);
    } catch {
      obj = {};
    }
  }
  if (!obj || typeof obj !== 'object') obj = {};

  const validPageSet = new Set<string>(ALL_ERP_PAGE_KEYS);
  const pages: ErpPageKey[] = Array.isArray(obj.pages)
    ? Array.from(
        new Set<ErpPageKey>(
          obj.pages.filter((p: any): p is ErpPageKey => typeof p === 'string' && validPageSet.has(p))
        )
      )
    : ['daily'];

  const rawActions = obj.actions && typeof obj.actions === 'object' ? obj.actions : {};
  const actions: ErpActionPermissions = {
    can_create_edit: Boolean(rawActions.can_create_edit),
    can_delete: Boolean(rawActions.can_delete),
    can_edit_past_days: Boolean(rawActions.can_edit_past_days),
    can_switch_branches: Boolean(rawActions.can_switch_branches),
    can_view_reports_summary: Boolean(rawActions.can_view_reports_summary),
    can_manage_users: Boolean(rawActions.can_manage_users)
  };

  // If user can manage users, ensure they can open Settings too
  if (actions.can_manage_users && !pages.includes('settings')) {
    pages.push('settings');
  }

  const allowedBranchIds = Array.isArray(obj.allowed_branch_ids)
    ? Array.from(
        new Set<number>(
          obj.allowed_branch_ids
            .map((id: any) => parseInt(String(id), 10))
            .filter((n: number) => Number.isInteger(n) && n > 0)
        )
      )
    : [];

  const allBranches = obj.all_branches === false && allowedBranchIds.length > 0 ? false : obj.all_branches !== false;

  return {
    pages,
    actions,
    all_branches: allBranches,
    allowed_branch_ids: allBranches ? [] : allowedBranchIds
  };
}

export const BLOCKLY_VISUAL_STYLE_STORAGE_KEY = 'ck_blockly_visual_style';

// Visual skins deliberately share one renderer.  These ids describe paint
// treatment only; they are not renderer/serialization versions.
export type BlocklyVisualStyle =
    | 'original'
    | 'pastel'
    | 'arcade'
    | 'sticker'
    | 'neon'
    | 'mono'
    | 'blueprint'
    | 'glass'
    | 'cyber'
    | 'forest'
    | 'sunset'
    | 'candy'
    | 'prism'
    | 'aurora'
    | 'ember';
export type BlocklyRendererName = 'thrasos';

export interface BlocklyVisualStyleStorageLike {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

export interface BlocklyVisualStyleOption {
    id: BlocklyVisualStyle;
    renderer: BlocklyRendererName;
    label: string;
    shortLabel: string;
    description: string;
}

export const BLOCKLY_VISUAL_STYLE_OPTIONS: readonly BlocklyVisualStyleOption[] = [
    {
        id: 'original',
        renderer: 'thrasos',
        label: '原版 CK',
        shortLabel: '原版',
        description: '保留 CK 默认配色与简洁边缘效果',
    },
    {
        id: 'pastel',
        renderer: 'thrasos',
        label: '浅色彩糖',
        shortLabel: '彩糖',
        description: '干净软色、圆润浅色字段，适合教学与日常创作',
    },
    {
        id: 'arcade',
        renderer: 'thrasos',
        label: '复古机能',
        shortLabel: '机能',
        description: '阶梯高光、硬描边和像素玩具般的厚重层次',
    },
    {
        id: 'sticker',
        renderer: 'thrasos',
        label: '手帐拼贴',
        shortLabel: '贴纸',
        description: '纸张颗粒、细缝线和暖色投影，保留多色分类',
    },
    {
        id: 'neon',
        renderer: 'thrasos',
        label: '霓虹荧光',
        shortLabel: '霓虹',
        description: '深色块体配荧光边缘，不用整块刺眼高亮',
    },
    {
        id: 'mono',
        renderer: 'thrasos',
        label: '石墨灰阶',
        shortLabel: '灰阶',
        description: '低干扰灰阶配色，适合专注阅读代码',
    },
    {
        id: 'blueprint',
        renderer: 'thrasos',
        label: '工程蓝图',
        shortLabel: '蓝图',
        description: '深海蓝底配制图细线网格，硬核硬件工程质感',
    },
    {
        id: 'glass',
        renderer: 'thrasos',
        label: '磨砂玻璃',
        shortLabel: '玻璃',
        description: '通透柔光高光质感与细腻白边，清爽现代',
    },
    {
        id: 'cyber',
        renderer: 'thrasos',
        label: '赛博矩阵',
        shortLabel: '赛博',
        description: '深曜石扫描线配电光高对比描边，暗黑极客风',
    },
    {
        id: 'forest',
        renderer: 'thrasos',
        label: '森系苔藓',
        shortLabel: '森系',
        description: '低饱和抹茶、松青与暖砂护眼配色，久看轻松',
    },
    {
        id: 'sunset',
        renderer: 'thrasos',
        label: '日落晚霞',
        shortLabel: '晚霞',
        description: '暖珊瑚、琥珀金与暮紫渐变，温暖富有活力',
    },
    {
        id: 'candy',
        renderer: 'thrasos',
        label: '奶油马卡龙',
        shortLabel: '马卡龙',
        description: '明亮轻盈的奶油糖果色与柔和白边，生动讨喜',
    },
    {
        id: 'prism',
        renderer: 'thrasos',
        label: '幻彩流光',
        shortLabel: '流光',
        description: '全画布同步流动的液态 RGB 块体 + 霓虹光边双流光，电竞感拉满',
    },
    {
        id: 'aurora',
        renderer: 'thrasos',
        label: '极光流萤',
        shortLabel: '极光',
        description: '冰蓝、翠青与暮紫整块流淌的极光动态光效，梦幻耐看',
    },
    {
        id: 'ember',
        renderer: 'thrasos',
        label: '脉冲星火',
        shortLabel: '星火',
        description: '熔岩赤橙整块流动配金红电流光边，硬件通电科技质感',
    },
] as const;

export const normalizeBlocklyVisualStyle = (value: unknown): BlocklyVisualStyle => {
    if (
        value === 'original'
        || value === 'pastel'
        || value === 'arcade'
        || value === 'sticker'
        || value === 'neon'
        || value === 'mono'
        || value === 'blueprint'
        || value === 'glass'
        || value === 'cyber'
        || value === 'forest'
        || value === 'sunset'
        || value === 'candy'
        || value === 'prism'
        || value === 'aurora'
        || value === 'ember'
    ) return value;

    // Migrate the first renderer-oriented preference set into visual-only
    // skins.  The workspace always keeps CK's Thrasos geometry now.
    if (value === 'modern') return 'pastel';
    if (value === 'classic') return 'arcade';
    if (value === 'round') return 'sticker';
    // Preserve the pre-skin CK appearance for new/invalid preferences.
    return 'original';
};

export const getBrowserBlocklyVisualStyleStorage = (): BlocklyVisualStyleStorageLike | null => {
    try {
        return typeof window !== 'undefined' ? window.localStorage : null;
    } catch {
        return null;
    }
};

export const readBlocklyVisualStyle = (
    storage?: BlocklyVisualStyleStorageLike | null,
): BlocklyVisualStyle => {
    try {
        return normalizeBlocklyVisualStyle(storage?.getItem(BLOCKLY_VISUAL_STYLE_STORAGE_KEY));
    } catch {
        return 'original';
    }
};

export const persistBlocklyVisualStyle = (
    style: BlocklyVisualStyle,
    storage?: BlocklyVisualStyleStorageLike | null,
): BlocklyVisualStyle => {
    const normalized = normalizeBlocklyVisualStyle(style);
    try {
        storage?.setItem(BLOCKLY_VISUAL_STYLE_STORAGE_KEY, normalized);
    } catch {
        // Visual preferences must never block editing when storage is denied.
    }
    return normalized;
};

export const blocklyRendererForVisualStyle = (
    style: BlocklyVisualStyle,
): BlocklyRendererName => (
    BLOCKLY_VISUAL_STYLE_OPTIONS.find(option => option.id === normalizeBlocklyVisualStyle(style))
        ?.renderer || 'thrasos'
);

export const blocklyVisualStyleOption = (
    style: BlocklyVisualStyle,
): BlocklyVisualStyleOption => (
    BLOCKLY_VISUAL_STYLE_OPTIONS.find(option => option.id === normalizeBlocklyVisualStyle(style))
        || BLOCKLY_VISUAL_STYLE_OPTIONS[0]
);

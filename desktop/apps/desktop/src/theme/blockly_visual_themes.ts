import * as Blockly from 'blockly/core';
import type { ResolvedTheme } from '../services/app_theme';
import type { BlocklyVisualStyle } from '../services/blockly_visual_style';

/*
 * These are paint palettes for one CK block language. Every option keeps the
 * same Thrasos renderer and block definitions; only block colours, field
 * accents and edge treatment change. The application owns the stage surface,
 * so componentStyles are always selected by light/dark mode, never by skin.
 */
type BlockStyle = {
    colourPrimary: string;
    colourSecondary: string;
    colourTertiary: string;
};

type BlockStyleMap = Record<string, BlockStyle>;

const ORIGINAL_BLOCK_STYLES: BlockStyleMap = {
    hat_blocks: { colourPrimary: '#5B6FBE', colourSecondary: '#4D5FA8', colourTertiary: '#3C4B86' },
    logic_blocks: { colourPrimary: '#4169E1', colourSecondary: '#3556BA', colourTertiary: '#294491' },
    loop_blocks: { colourPrimary: '#20B2AA', colourSecondary: '#178E88', colourTertiary: '#116E6A' },
    math_blocks: { colourPrimary: '#6BAA16', colourSecondary: '#568A11', colourTertiary: '#41690D' },
    text_blocks: { colourPrimary: '#B9772A', colourSecondary: '#985F20', colourTertiary: '#754817' },
    procedure_blocks: { colourPrimary: '#8A57A5', colourSecondary: '#704486', colourTertiary: '#563468' },
    list_blocks: { colourPrimary: '#5F63B6', colourSecondary: '#4C4F95', colourTertiary: '#393B72' },
    variable_blocks: { colourPrimary: '#C05078', colourSecondary: '#A13D61', colourTertiary: '#7E304B' },
    variable_dynamic_blocks: { colourPrimary: '#A74F91', colourSecondary: '#883E75', colourTertiary: '#682E5A' },
};

const PASTEL_BLOCK_STYLES: BlockStyleMap = {
    hat_blocks: { colourPrimary: '#8AA7E8', colourSecondary: '#7290D1', colourTertiary: '#5B73B0' },
    logic_blocks: { colourPrimary: '#7E9DEB', colourSecondary: '#6885CF', colourTertiary: '#526AAA' },
    loop_blocks: { colourPrimary: '#69C3C0', colourSecondary: '#51A9A6', colourTertiary: '#3F8E8A' },
    math_blocks: { colourPrimary: '#B1D866', colourSecondary: '#96BD4D', colourTertiary: '#789E39' },
    text_blocks: { colourPrimary: '#F1B56C', colourSecondary: '#D99A53', colourTertiary: '#B8793D' },
    procedure_blocks: { colourPrimary: '#B69AE1', colourSecondary: '#997DC5', colourTertiary: '#795FA5' },
    list_blocks: { colourPrimary: '#A2B0EA', colourSecondary: '#8795D0', colourTertiary: '#6D78AE' },
    variable_blocks: { colourPrimary: '#EC9BB5', colourSecondary: '#D77B9A', colourTertiary: '#B85E7D' },
    variable_dynamic_blocks: { colourPrimary: '#DB9CCD', colourSecondary: '#BD7CB1', colourTertiary: '#9B6091' },
};

const ARCADE_BLOCK_STYLES: BlockStyleMap = {
    hat_blocks: { colourPrimary: '#FF8A1F', colourSecondary: '#D9650D', colourTertiary: '#9E4108' },
    logic_blocks: { colourPrimary: '#FF9D27', colourSecondary: '#D77A11', colourTertiary: '#A55508' },
    loop_blocks: { colourPrimary: '#00B8B0', colourSecondary: '#008D8B', colourTertiary: '#006364' },
    math_blocks: { colourPrimary: '#A6CF19', colourSecondary: '#7FA90D', colourTertiary: '#5B7907' },
    text_blocks: { colourPrimary: '#E6A800', colourSecondary: '#BA7F00', colourTertiary: '#875900' },
    procedure_blocks: { colourPrimary: '#B34DE0', colourSecondary: '#8830AE', colourTertiary: '#5E1C7C' },
    list_blocks: { colourPrimary: '#6558DE', colourSecondary: '#4D43B0', colourTertiary: '#352C82' },
    variable_blocks: { colourPrimary: '#EC3C83', colourSecondary: '#BF2868', colourTertiary: '#8A194A' },
    variable_dynamic_blocks: { colourPrimary: '#D83B89', colourSecondary: '#AB286A', colourTertiary: '#781B4B' },
};

const STICKER_BLOCK_STYLES: BlockStyleMap = {
    hat_blocks: { colourPrimary: '#7791C7', colourSecondary: '#5F76A8', colourTertiary: '#475A87' },
    logic_blocks: { colourPrimary: '#C97849', colourSecondary: '#A95E35', colourTertiary: '#834524' },
    loop_blocks: { colourPrimary: '#70B7A9', colourSecondary: '#55988D', colourTertiary: '#3D786F' },
    math_blocks: { colourPrimary: '#A4C95C', colourSecondary: '#83A744', colourTertiary: '#63842F' },
    text_blocks: { colourPrimary: '#E5AC5A', colourSecondary: '#C98E3D', colourTertiary: '#9E6D2D' },
    procedure_blocks: { colourPrimary: '#B67898', colourSecondary: '#975D7E', colourTertiary: '#764663' },
    list_blocks: { colourPrimary: '#65A6A8', colourSecondary: '#4F878A', colourTertiary: '#39686C' },
    variable_blocks: { colourPrimary: '#D47F9B', colourSecondary: '#B96280', colourTertiary: '#944A65' },
    variable_dynamic_blocks: { colourPrimary: '#C78CB4', colourSecondary: '#A96F98', colourTertiary: '#855579' },
};

const NEON_BLOCK_STYLES: BlockStyleMap = {
    hat_blocks: { colourPrimary: '#5E7BFF', colourSecondary: '#3F56D1', colourTertiary: '#27379A' },
    logic_blocks: { colourPrimary: '#3D8BFF', colourSecondary: '#2464D0', colourTertiary: '#174399' },
    loop_blocks: { colourPrimary: '#00D6C9', colourSecondary: '#00A99F', colourTertiary: '#007B75' },
    math_blocks: { colourPrimary: '#B8E52B', colourSecondary: '#8FBB12', colourTertiary: '#638600' },
    text_blocks: { colourPrimary: '#FFC52E', colourSecondary: '#D89500', colourTertiary: '#9D6500' },
    procedure_blocks: { colourPrimary: '#D45CFF', colourSecondary: '#A238D2', colourTertiary: '#6E1C99' },
    list_blocks: { colourPrimary: '#8B6CFF', colourSecondary: '#6548D1', colourTertiary: '#422A9A' },
    variable_blocks: { colourPrimary: '#FF5CA8', colourSecondary: '#D93682', colourTertiary: '#A31F5C' },
    variable_dynamic_blocks: { colourPrimary: '#FF62D3', colourSecondary: '#D63EAA', colourTertiary: '#9F257D' },
};

const MONO_BLOCK_STYLES: BlockStyleMap = {
    hat_blocks: { colourPrimary: '#94A3B8', colourSecondary: '#718096', colourTertiary: '#4B5563' },
    logic_blocks: { colourPrimary: '#64748B', colourSecondary: '#475569', colourTertiary: '#334155' },
    loop_blocks: { colourPrimary: '#A1A1AA', colourSecondary: '#737373', colourTertiary: '#525252' },
    math_blocks: { colourPrimary: '#D4D4D8', colourSecondary: '#A3A3A3', colourTertiary: '#737373' },
    text_blocks: { colourPrimary: '#A8A29E', colourSecondary: '#78716C', colourTertiary: '#57534E' },
    procedure_blocks: { colourPrimary: '#A1A1AA', colourSecondary: '#71717A', colourTertiary: '#52525B' },
    list_blocks: { colourPrimary: '#94A3B8', colourSecondary: '#64748B', colourTertiary: '#475569' },
    variable_blocks: { colourPrimary: '#B4B4B8', colourSecondary: '#858585', colourTertiary: '#5F5F63' },
    variable_dynamic_blocks: { colourPrimary: '#A3A3A3', colourSecondary: '#737373', colourTertiary: '#525252' },
};

const BLUEPRINT_BLOCK_STYLES: BlockStyleMap = {
    hat_blocks: { colourPrimary: '#1D4ED8', colourSecondary: '#1E40AF', colourTertiary: '#1E3A8A' },
    logic_blocks: { colourPrimary: '#2563EB', colourSecondary: '#1D4ED8', colourTertiary: '#1E40AF' },
    loop_blocks: { colourPrimary: '#0E7490', colourSecondary: '#155E75', colourTertiary: '#164E63' },
    math_blocks: { colourPrimary: '#0369A1', colourSecondary: '#075985', colourTertiary: '#0C4A6E' },
    text_blocks: { colourPrimary: '#335C99', colourSecondary: '#28497C', colourTertiary: '#1D375E' },
    procedure_blocks: { colourPrimary: '#3730A3', colourSecondary: '#312E81', colourTertiary: '#26246A' },
    list_blocks: { colourPrimary: '#1E5B9A', colourSecondary: '#17487C', colourTertiary: '#11375E' },
    variable_blocks: { colourPrimary: '#0F766E', colourSecondary: '#115E59', colourTertiary: '#134E4A' },
    variable_dynamic_blocks: { colourPrimary: '#1D648A', colourSecondary: '#164E6E', colourTertiary: '#103B54' },
};

const GLASS_BLOCK_STYLES: BlockStyleMap = {
    hat_blocks: { colourPrimary: '#4F74B8', colourSecondary: '#3F5F99', colourTertiary: '#314B7B' },
    logic_blocks: { colourPrimary: '#3B82C4', colourSecondary: '#2E6AA3', colourTertiary: '#245382' },
    loop_blocks: { colourPrimary: '#2D9D8F', colourSecondary: '#238075', colourTertiary: '#1B665D' },
    math_blocks: { colourPrimary: '#5D9C42', colourSecondary: '#4A7E34', colourTertiary: '#396228' },
    text_blocks: { colourPrimary: '#C07A3E', colourSecondary: '#9E6330', colourTertiary: '#7C4D25' },
    procedure_blocks: { colourPrimary: '#7E5BB5', colourSecondary: '#664894', colourTertiary: '#4F3774' },
    list_blocks: { colourPrimary: '#5A6AC2', colourSecondary: '#48559F', colourTertiary: '#37427D' },
    variable_blocks: { colourPrimary: '#B85284', colourSecondary: '#96416A', colourTertiary: '#763153' },
    variable_dynamic_blocks: { colourPrimary: '#9E549B', colourSecondary: '#80427E', colourTertiary: '#633262' },
};

const CYBER_BLOCK_STYLES: BlockStyleMap = {
    hat_blocks: { colourPrimary: '#0EA5E9', colourSecondary: '#0284C7', colourTertiary: '#0369A1' },
    logic_blocks: { colourPrimary: '#38BDF8', colourSecondary: '#0EA5E9', colourTertiary: '#0284C7' },
    loop_blocks: { colourPrimary: '#10B981', colourSecondary: '#059669', colourTertiary: '#047857' },
    math_blocks: { colourPrimary: '#84CC16', colourSecondary: '#65A30D', colourTertiary: '#4D7C0F' },
    text_blocks: { colourPrimary: '#F59E0B', colourSecondary: '#D97706', colourTertiary: '#B45309' },
    procedure_blocks: { colourPrimary: '#A855F7', colourSecondary: '#9333EA', colourTertiary: '#7E22CE' },
    list_blocks: { colourPrimary: '#6366F1', colourSecondary: '#4F46E5', colourTertiary: '#4338CA' },
    variable_blocks: { colourPrimary: '#EC4899', colourSecondary: '#DB2777', colourTertiary: '#BE185D' },
    variable_dynamic_blocks: { colourPrimary: '#D946EF', colourSecondary: '#C026D3', colourTertiary: '#A21CAF' },
};

const FOREST_BLOCK_STYLES: BlockStyleMap = {
    hat_blocks: { colourPrimary: '#4B7A5E', colourSecondary: '#3C644C', colourTertiary: '#2E4E3B' },
    logic_blocks: { colourPrimary: '#3F7278', colourSecondary: '#325C61', colourTertiary: '#26474B' },
    loop_blocks: { colourPrimary: '#52824F', colourSecondary: '#41693F', colourTertiary: '#325131' },
    math_blocks: { colourPrimary: '#6F8A42', colourSecondary: '#5A7134', colourTertiary: '#465828' },
    text_blocks: { colourPrimary: '#9B754B', colourSecondary: '#7E5E3B', colourTertiary: '#62482D' },
    procedure_blocks: { colourPrimary: '#6F6289', colourSecondary: '#5A4F70', colourTertiary: '#463D57' },
    list_blocks: { colourPrimary: '#4D7588', colourSecondary: '#3E5F6E', colourTertiary: '#304955' },
    variable_blocks: { colourPrimary: '#96616A', colourSecondary: '#7A4E55', colourTertiary: '#5F3C42' },
    variable_dynamic_blocks: { colourPrimary: '#856078', colourSecondary: '#6C4D61', colourTertiary: '#543B4B' },
};

const SUNSET_BLOCK_STYLES: BlockStyleMap = {
    hat_blocks: { colourPrimary: '#D95D39', colourSecondary: '#B94A2A', colourTertiary: '#933920' },
    logic_blocks: { colourPrimary: '#B85070', colourSecondary: '#973F5A', colourTertiary: '#773146' },
    loop_blocks: { colourPrimary: '#C96F28', colourSecondary: '#A65A1E', colourTertiary: '#834616' },
    math_blocks: { colourPrimary: '#BA8123', colourSecondary: '#98681A', colourTertiary: '#775112' },
    text_blocks: { colourPrimary: '#C65B4B', colourSecondary: '#A4493C', colourTertiary: '#82392E' },
    procedure_blocks: { colourPrimary: '#7B4E8E', colourSecondary: '#633E73', colourTertiary: '#4D2F59' },
    list_blocks: { colourPrimary: '#965282', colourSecondary: '#7A4169', colourTertiary: '#5E3251' },
    variable_blocks: { colourPrimary: '#C74968', colourSecondary: '#A43A54', colourTertiary: '#822D42' },
    variable_dynamic_blocks: { colourPrimary: '#AC4E7E', colourSecondary: '#8C3E66', colourTertiary: '#6E2F50' },
};

const CANDY_BLOCK_STYLES: BlockStyleMap = {
    hat_blocks: { colourPrimary: '#74C7B8', colourSecondary: '#5BB0A1', colourTertiary: '#469285' },
    logic_blocks: { colourPrimary: '#7FB4F2', colourSecondary: '#659CDC', colourTertiary: '#4E82C0' },
    loop_blocks: { colourPrimary: '#8FD694', colourSecondary: '#75BE7A', colourTertiary: '#5CA361' },
    math_blocks: { colourPrimary: '#C8DC6C', colourSecondary: '#B0C454', colourTertiary: '#94A83F' },
    text_blocks: { colourPrimary: '#F7B47E', colourSecondary: '#DF9B64', colourTertiary: '#C2804C' },
    procedure_blocks: { colourPrimary: '#BC9CEB', colourSecondary: '#A281D3', colourTertiary: '#8767B7' },
    list_blocks: { colourPrimary: '#9AAEF2', colourSecondary: '#8095DC', colourTertiary: '#687BC0' },
    variable_blocks: { colourPrimary: '#F29BB9', colourSecondary: '#DA81A0', colourTertiary: '#BE6887' },
    variable_dynamic_blocks: { colourPrimary: '#E39ED4', colourSecondary: '#CA84BC', colourTertiary: '#AE6AA0' },
};

const PRISM_BLOCK_STYLES: BlockStyleMap = {
    hat_blocks: { colourPrimary: '#EC4899', colourSecondary: '#DB2777', colourTertiary: '#BE185D' },
    logic_blocks: { colourPrimary: '#38BDF8', colourSecondary: '#0EA5E9', colourTertiary: '#0284C7' },
    loop_blocks: { colourPrimary: '#10B981', colourSecondary: '#059669', colourTertiary: '#047857' },
    math_blocks: { colourPrimary: '#84CC16', colourSecondary: '#65A30D', colourTertiary: '#4D7C0F' },
    text_blocks: { colourPrimary: '#F59E0B', colourSecondary: '#D97706', colourTertiary: '#B45309' },
    procedure_blocks: { colourPrimary: '#A855F7', colourSecondary: '#9333EA', colourTertiary: '#7E22CE' },
    list_blocks: { colourPrimary: '#6366F1', colourSecondary: '#4F46E5', colourTertiary: '#4338CA' },
    variable_blocks: { colourPrimary: '#F43F5E', colourSecondary: '#E11D48', colourTertiary: '#BE123C' },
    variable_dynamic_blocks: { colourPrimary: '#D946EF', colourSecondary: '#C026D3', colourTertiary: '#A21CAF' },
};

const AURORA_BLOCK_STYLES: BlockStyleMap = {
    hat_blocks: { colourPrimary: '#06B6D4', colourSecondary: '#0891B2', colourTertiary: '#0E7490' },
    logic_blocks: { colourPrimary: '#3B82F6', colourSecondary: '#2563EB', colourTertiary: '#1D4ED8' },
    loop_blocks: { colourPrimary: '#10B981', colourSecondary: '#059669', colourTertiary: '#047857' },
    math_blocks: { colourPrimary: '#14B8A6', colourSecondary: '#0D9488', colourTertiary: '#0F766E' },
    text_blocks: { colourPrimary: '#818CF8', colourSecondary: '#6366F1', colourTertiary: '#4F46E5' },
    procedure_blocks: { colourPrimary: '#A855F7', colourSecondary: '#9333EA', colourTertiary: '#7E22CE' },
    list_blocks: { colourPrimary: '#6366F1', colourSecondary: '#4F46E5', colourTertiary: '#4338CA' },
    variable_blocks: { colourPrimary: '#C084FC', colourSecondary: '#A855F7', colourTertiary: '#9333EA' },
    variable_dynamic_blocks: { colourPrimary: '#38BDF8', colourSecondary: '#0EA5E9', colourTertiary: '#0284C7' },
};

const EMBER_BLOCK_STYLES: BlockStyleMap = {
    hat_blocks: { colourPrimary: '#F97316', colourSecondary: '#EA580C', colourTertiary: '#C2410C' },
    logic_blocks: { colourPrimary: '#F59E0B', colourSecondary: '#D97706', colourTertiary: '#B45309' },
    loop_blocks: { colourPrimary: '#EF4444', colourSecondary: '#DC2626', colourTertiary: '#B91C1C' },
    math_blocks: { colourPrimary: '#EAB308', colourSecondary: '#CA8A04', colourTertiary: '#A16207' },
    text_blocks: { colourPrimary: '#FB923C', colourSecondary: '#F97316', colourTertiary: '#EA580C' },
    procedure_blocks: { colourPrimary: '#F43F5E', colourSecondary: '#E11D48', colourTertiary: '#BE123C' },
    list_blocks: { colourPrimary: '#D97706', colourSecondary: '#B45309', colourTertiary: '#92400E' },
    variable_blocks: { colourPrimary: '#EC4899', colourSecondary: '#DB2777', colourTertiary: '#BE185D' },
    variable_dynamic_blocks: { colourPrimary: '#FB7185', colourSecondary: '#F43F5E', colourTertiary: '#E11D48' },
};

const FONT_STYLE = {
    family: '"Inter", "Segoe UI", "Microsoft YaHei", "Roboto", Helvetica, Arial, sans-serif',
    weight: 'bold',
    size: 12,
} as const;

const LIGHT_COMPONENTS = {
    workspaceBackgroundColour: '#fbfcfe',
    toolboxBackgroundColour: '#f2f5f8',
    toolboxForegroundColour: '#475569',
    flyoutBackgroundColour: '#f2f5f8',
    flyoutForegroundColour: '#475569',
    flyoutOpacity: 0.98,
    scrollbarColour: '#aebdcb',
    scrollbarOpacity: 0.58,
    insertionMarkerColour: '#14b8a6',
    insertionMarkerOpacity: 0.32,
    cursorColour: '#14b8a6',
    markerColour: '#0f766e',
    selectedGlowColour: '#14b8a6',
    selectedGlowOpacity: 0.32,
    replacementGlowColour: '#d97706',
    replacementGlowOpacity: 0.34,
} as const;

const DARK_COMPONENTS = {
    workspaceBackgroundColour: '#0b1220',
    toolboxBackgroundColour: '#111827',
    toolboxForegroundColour: '#cbd5e1',
    flyoutBackgroundColour: '#111827',
    flyoutForegroundColour: '#cbd5e1',
    flyoutOpacity: 0.98,
    scrollbarColour: '#526177',
    scrollbarOpacity: 0.72,
    insertionMarkerColour: '#2dd4bf',
    insertionMarkerOpacity: 0.38,
    cursorColour: '#2dd4bf',
    markerColour: '#5eead4',
    selectedGlowColour: '#facc15',
    selectedGlowOpacity: 0.52,
    replacementGlowColour: '#fb923c',
    replacementGlowOpacity: 0.54,
} as const;

const blockStylesFor = (style: BlocklyVisualStyle): BlockStyleMap => {
    switch (style) {
        case 'original': return ORIGINAL_BLOCK_STYLES;
        case 'arcade': return ARCADE_BLOCK_STYLES;
        case 'sticker': return STICKER_BLOCK_STYLES;
        case 'neon': return NEON_BLOCK_STYLES;
        case 'mono': return MONO_BLOCK_STYLES;
        case 'blueprint': return BLUEPRINT_BLOCK_STYLES;
        case 'glass': return GLASS_BLOCK_STYLES;
        case 'cyber': return CYBER_BLOCK_STYLES;
        case 'forest': return FOREST_BLOCK_STYLES;
        case 'sunset': return SUNSET_BLOCK_STYLES;
        case 'candy': return CANDY_BLOCK_STYLES;
        case 'prism': return PRISM_BLOCK_STYLES;
        case 'aurora': return AURORA_BLOCK_STYLES;
        case 'ember': return EMBER_BLOCK_STYLES;
        case 'pastel':
        default: return PASTEL_BLOCK_STYLES;
    }
};

const defineStyleTheme = (
    style: BlocklyVisualStyle,
    colourMode: ResolvedTheme,
): Blockly.Theme => Blockly.Theme.defineTheme(`ck_${style}_${colourMode}`, {
    name: `ck_${style}_${colourMode}`,
    base: Blockly.Themes.Classic,
    blockStyles: blockStylesFor(style),
    // The shell owns the stage/flyout surface. A sticker/neon skin therefore
    // cannot turn a dark workspace white or change the application backdrop.
    componentStyles: colourMode === 'dark' ? DARK_COMPONENTS : LIGHT_COMPONENTS,
    fontStyle: FONT_STYLE,
    startHats: true,
});

const THEMES: Record<BlocklyVisualStyle, Record<ResolvedTheme, Blockly.Theme>> = {
    original: {
        light: defineStyleTheme('original', 'light'),
        dark: defineStyleTheme('original', 'dark'),
    },
    pastel: {
        light: defineStyleTheme('pastel', 'light'),
        dark: defineStyleTheme('pastel', 'dark'),
    },
    arcade: {
        light: defineStyleTheme('arcade', 'light'),
        dark: defineStyleTheme('arcade', 'dark'),
    },
    sticker: {
        light: defineStyleTheme('sticker', 'light'),
        dark: defineStyleTheme('sticker', 'dark'),
    },
    neon: {
        light: defineStyleTheme('neon', 'light'),
        dark: defineStyleTheme('neon', 'dark'),
    },
    mono: {
        light: defineStyleTheme('mono', 'light'),
        dark: defineStyleTheme('mono', 'dark'),
    },
    blueprint: {
        light: defineStyleTheme('blueprint', 'light'),
        dark: defineStyleTheme('blueprint', 'dark'),
    },
    glass: {
        light: defineStyleTheme('glass', 'light'),
        dark: defineStyleTheme('glass', 'dark'),
    },
    cyber: {
        light: defineStyleTheme('cyber', 'light'),
        dark: defineStyleTheme('cyber', 'dark'),
    },
    forest: {
        light: defineStyleTheme('forest', 'light'),
        dark: defineStyleTheme('forest', 'dark'),
    },
    sunset: {
        light: defineStyleTheme('sunset', 'light'),
        dark: defineStyleTheme('sunset', 'dark'),
    },
    candy: {
        light: defineStyleTheme('candy', 'light'),
        dark: defineStyleTheme('candy', 'dark'),
    },
    prism: {
        light: defineStyleTheme('prism', 'light'),
        dark: defineStyleTheme('prism', 'dark'),
    },
    aurora: {
        light: defineStyleTheme('aurora', 'light'),
        dark: defineStyleTheme('aurora', 'dark'),
    },
    ember: {
        light: defineStyleTheme('ember', 'light'),
        dark: defineStyleTheme('ember', 'dark'),
    },
};

export const getBlocklyVisualTheme = (
    style: BlocklyVisualStyle,
    colourMode: ResolvedTheme,
): Blockly.Theme => THEMES[style]?.[colourMode] || THEMES.original[colourMode];

// Backwards-compatible aliases for code that only switches light/dark mode.
export const CKModernLightTheme = THEMES.pastel.light;
export const CKModernDarkTheme = THEMES.pastel.dark;

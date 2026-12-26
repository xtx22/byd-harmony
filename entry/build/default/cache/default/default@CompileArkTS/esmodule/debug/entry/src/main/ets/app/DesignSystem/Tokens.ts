/**
 * 设计令牌（Design Tokens）—— 全站唯一的视觉事实来源。
 *
 * 原则：
 *  1. 页面/组件**只允许**引用这里的令牌，不许写魔法值颜色或字号；
 *  2. 深色是主形态（车控夜间使用最多），浅色是等价映射，不是"反色补丁"；
 *  3. 后续 P6 鸿蒙 7 重塑只改这一个文件 + Material.ets，即可整体换肤。
 */
/** 一套配色。字段名短是刻意的：页面里高频引用，长名会把布局代码淹掉。 */
export interface Palette {
    /** 应用底色（最底层） */
    bg: string;
    /** 次级底色（分区、吸底区域） */
    bgElev: string;
    /** 卡片底色（半透明，配合自绘材质） */
    card: string;
    /** 卡片高光描边（1px，营造"浮起的层"） */
    cardStroke: string;
    /** 主文字 */
    text: string;
    /** 次文字 */
    textSub: string;
    /** 弱文字（时间戳、单位） */
    textDim: string;
    /** 品牌主色（青） */
    accent: string;
    /** 主色低饱和版（底衬、选中态） */
    accentSoft: string;
    /** 成功 */
    ok: string;
    /** 警告 */
    warn: string;
    /** 危险/失败 */
    danger: string;
    /** 分割线 */
    divider: string;
    /** 光晕色（状态光、材质反馈色） */
    glow: string;
    /** ★ fix74：玻璃卡面色（半透明，透出全局背景图；见 DARK.cardGlass 注释） */
    cardGlass: string;
    /** ★ fix74：玻璃卡描边 */
    cardGlassStroke: string;
    /** ★ fix75：更亮的玻璃（悬浮 Tab 条、浮层），比 cardGlass 更透一点 */
    cardGlassDeep: string;
    /** ★ fix75：更暗的玻璃（页内次级卡） */
    cardGlassSoft: string;
    /** ★ fix75：凹槽底（输入框、内嵌绘图区、列表行）——比玻璃卡再深一层的「坑」 */
    well: string;
    /** ★ fix75：凹槽底·加重版（按钮底，比 well 亮一级） */
    wellStrong: string;
    /**
     * ★ fix109：控件平涂底色 —— 「与主题同色的实底，但不做任何模糊/半透明材质」。
     *   用途：压在玻璃卡上的小圆形按钮（如空调温度 ±），这类控件面积小、又直接坐在
     *   半透明卡面上，用 bgElev（#0A111C）会变成两个"黑洞"，用 cardGlass 这类半透明
     *   色又会和卡片糊在一起分不出边界。所以给一枚**同色系、已算好合成结果的不透明色**：
     *   深色取卡片玻璃合成后的深蓝再提亮一档，浅色取白卡上的浅灰蓝。
     */
    controlFlat: string;
    /**
     * ★ 2026-11-08（用户：「把气泡换为与卡片相同的主题」）：长按说明气泡的底色。
     *   气泡是**压在卡片上**的浮层，之前借用 controlFlat（偏灰的平涂实底），
     *   和卡片那层「深蓝玻璃」明显不是一套材质。这里取 cardGlass 的 RGB 当浮层底色：
     *   深色仍是卡片那抹深蓝，浅色仍是近白。配合气泡上的**背景模糊**
     *   （BlurStyle.BACKGROUND_THICK，见 BleView 的 bindPopup）才敢让它半透明 ——
     *   只模糊不提色，下面的参数名被糊掉，字压字才不会互相干扰。
     */
    cardFloat: string;
    /** ★ fix75：细描边 / 内部分隔线（1vp 发丝线） */
    hairline: string;
    /** ★ fix75：明显描边（输入框、按钮、胶囊） */
    hairlineStrong: string;
    /** ★ fix75：极淡填充（微亮胶囊底、选中底） */
    tintFaint: string;
    /** ★ fix75：图表网格线（示波器横竖网格） */
    grid: string;
    /** ★ fix75：图表刻度 / 轴标签文字 */
    plotText: string;
    /** ★ fix75：主色底上的前景（按钮文字 / 图标）——深色主题用近黑，浅色主题的暗青底上必须用白 */
    onAccent: string;
    // ───────── 液态玻璃底栏（★ 2026-11-13）─────────
    /**
     * ★ 2026-11-13（用户：「tab 切换参考视频中的动画效果及背景换为液态玻璃效果」）：
     *   底部 Tab 栏这套材质专门单列成令牌，理由与 cardGlass 那批相同 ——
     *   栏体是**全站唯一一处常驻 backdropBlur 的整屏宽图层**，它的透明度/模糊
     *   一旦和别处共用，改一个地方会连带动到卡片观感。这里 6 枚各管一层：
     *
     *     dockGlass  栏体基色（半透明，压在 backdropBlur 上）
     *     dockSheen  上沿高光渐变的起点色（模拟玻璃的"厚度"，向下渐隐到全透明）
     *     dockEdge   上沿发丝亮边（1vp，液态玻璃的折射线）
     *     dockGlow   光晕的羽化外圈色（半透明，向外渐隐到全透明）
     *     dockGlowCore 光晕的亮核色（比 dockGlow 更实，圆心的"火苗"就靠它）
     *
     * ★ 2026-11-13 二轮（用户：「删除高亮胶囊，光晕修改为以图标中心为圆心的圆形…
     *   仅切换时显示，切换完成后隐藏」）：原先的 dockLens / dockLensFoot / dockLensEdge
     *   三枚（玻璃透镜胶囊的底/收尾/亮边）已随胶囊一起删除 —— 现在没有任何常驻底板，
     *   选中态只靠图标变色 + 切换瞬间的一团圆形光晕表达。
     */
    dockGlass: string;
    dockSheen: string;
    dockEdge: string;
    dockGlow: string;
    dockGlowCore: string;
}
/** 深色（主形态）：底近黑、卡片深蓝灰、青作强调。 */
export const DARK: Palette = {
    bg: '#05080F',
    bgElev: '#0A111C',
    card: '#0E1826',
    cardStroke: '#1C2C42',
    /**
     * ★ fix74：页面卡片实际用的「玻璃卡」面色/描边（半透明，透出全局背景图）。
     *   原先散落在各页写死（#4A101828 / #33FFFFFF），浅色主题没这套值，
     *   导致切浅色后卡片仍是深色玻璃、灰字不可读 —— 收敛成令牌，深色值与旧写死值**完全一致**，
     *   深色观感零变化；浅色给白色玻璃。
     */
    cardGlass: '#4A101828',
    cardGlassStroke: '#33FFFFFF',
    cardGlassDeep: '#3D121C2C',
    cardGlassSoft: '#2E0E1724',
    /**
     * ★ fix75：凹槽/发丝线/网格 —— 原先散落写死的白色系（#2A0E1724 / #1FFFFFFF /
     *   #26FFFFFF / #0DFFFFFF / #2A16283E / #80D9D9D9）。深色值与旧写死值**完全一致**，
     *   深色观感零变化；浅色给灰蓝系，避免白线白底糊成一片。
     */
    well: '#2A0E1724',
    wellStrong: '#2A16283E',
    /** ★ fix109：深蓝灰实底（与卡片同色系、比卡面亮一档，不用模糊也不会糊成黑块） */
    controlFlat: '#17293F',
    /** 卡片同色的浮层底（cardGlass 的 RGB，透明度比卡片略高一档，下面还有背景模糊垫着） */
    cardFloat: '#8C101828',
    hairline: '#1FFFFFFF',
    hairlineStrong: '#26FFFFFF',
    tintFaint: '#0DFFFFFF',
    grid: '#80D9D9D9',
    plotText: '#8199CC',
    onAccent: '#042530',
    text: '#E9F2FF',
    textSub: '#9DB0CB',
    textDim: '#61748F',
    accent: '#2AD4EE',
    accentSoft: '#0E2C38',
    ok: '#3ED598',
    warn: '#F5C451',
    danger: '#FF7A7A',
    divider: '#16243A',
    glow: '#59F0FF',
    /** ★ 2026-11-13 液态玻璃底栏：深色下基色维持原 #590A1220（与 fix100 定稿一致），
     *  靠上沿高光 + 发丝线 + 光晕三层做出「玻璃」而不靠提高不透明度。 */
    dockGlass: '#590A1220',
    dockSheen: '#33FFFFFF',
    dockEdge: '#2EFFFFFF',
    /**
     * ★ 2026-11-13 三轮：胶囊光晕**整块只有这一种颜色**（形状靠 borderRadius、羽化靠 blur）。
     *   透明度从 30% 压到 24% —— 换成大面积胶囊后，30% 在深色栏上会读成"实心色块"而不是光。
     *   dockGlowCore 留给需要"亮核"的场合（当前胶囊是单层，暂未使用）。
     */
    dockGlow: '#3D2AD4EE',
    dockGlowCore: '#8C2AD4EE',
};
/** 浅色：同一套语义，压暗强调色保证在浅底上的对比度。 */
export const LIGHT: Palette = {
    bg: '#F3F6FB',
    bgElev: '#FFFFFF',
    card: '#FFFFFF',
    cardStroke: '#DDE6F2',
    /** ★ fix74：浅色玻璃卡（白色高透，压在浅色罩层上近白）；描边用灰蓝细线才看得见。 */
    cardGlass: '#C2F6FAFD',
    cardGlassStroke: '#668CA0BE',
    cardGlassDeep: '#D8FFFFFF',
    cardGlassSoft: '#B8F6FAFD',
    /**
     * ★ fix75：浅色下的凹槽 —— 不能再是白线：well 用淡灰蓝让输入框/绘图区「沉」下去，
     *   发丝线/描边用灰蓝透明（深色线在浅底上才看得见），网格线压到 #4D5E748C 让曲线更突出。
     */
    well: '#E9EFF8',
    wellStrong: '#F5F8FD',
    /** ★ fix109：浅色下的平涂控件底（白卡上的一层浅灰蓝，仍是"面"不是"线"） */
    controlFlat: '#E7EEF7',
    /** 卡片同色的浮层底（浅色 cardGlass 的 RGB，透明度比卡片略高一档） */
    cardFloat: '#F2F8FAFD',
    hairline: '#1F0F1B2D',
    hairlineStrong: '#2E0F1B2D',
    tintFaint: '#0A0F1B2D',
    grid: '#4D5E748C',
    plotText: '#5E748C',
    onAccent: '#FFFFFF',
    text: '#0F1B2D',
    textSub: '#4C5F79',
    textDim: '#5E748C',
    accent: '#0E9CB4',
    accentSoft: '#DCF3F7',
    ok: '#0E9F6E',
    warn: '#B7791F',
    danger: '#D64545',
    divider: '#E6EDF6',
    glow: '#22B8D4',
    /** ★ 2026-11-13 液态玻璃底栏：浅色下玻璃是「白色浓雾」，光晕用压暗过的青（#0E9CB4）。 */
    dockGlass: '#59FFFFFF',
    dockSheen: '#40FFFFFF',
    dockEdge: '#240F1B2D',
    /** 浅底上青色本来就"重"，同样再压一档（29% / 48%）。 */
    dockGlow: '#4A22B8D4',
    dockGlowCore: '#7A22B8D4',
};
/**
 * ★ fix75：恒定深色层的前景色 —— **不随主题翻转**。
 *
 * 为什么需要这一套：车模卡压在车图上（车图恒定深色）、Canvas 绘图区、
 * 音量弹层这些区域，无论主题深/浅，底子都是深的。若在这里用随主题翻转的
 * textDim / cardGlass，切到浅色就会「深字压深底」，指标条标签看着发灰发淡。
 * 所以把这些位置的前景色单列成常量：深色主题下与旧值一致（观感零变化），
 * 浅色主题下同样保持浅色字，永远可读。
 */
export interface OnDarkPalette {
    /** 主文字（指标数值、胎压值） */
    text: string;
    /** 次文字（指标标签、轮位名） */
    sub: string;
    /** 弱文字（单位、极小注记） */
    dim: string;
    /** 强调色（深底上的青，不能用随主题变深的 LIGHT.accent） */
    accent: string;
    /** 卡片细描边 */
    stroke: string;
    /** 浮层/玻璃卡描边 */
    strokeStrong: string;
    /** 内部分隔线（1vp） */
    hairline: string;
    /** 车模卡底部数据条底 */
    glass: string;
    /** 状态胶囊底 */
    pill: string;
    /** 微亮胶囊底 */
    tint: string;
    /** 恒定深色弹层底 */
    sheet: string;
}
export const ON_DARK: OnDarkPalette = {
    text: '#E9F2FF',
    /** 旧值 #8CA0BE / #93AAC9 在 9~10fp 上偏淡（用户反馈「略淡」）→ 整体提亮一档 */
    sub: '#B3C6DE',
    dim: '#93AAC9',
    accent: '#2AD4EE',
    stroke: '#2BFFFFFF',
    strokeStrong: '#38FFFFFF',
    hairline: '#26FFFFFF',
    glass: '#4005080F',
    pill: '#590E1724',
    tint: '#2EFFFFFF',
    sheet: '#F20E1826',
};
/** 间距（vp）。8 栅格。 */ export interface Spacing {
    xxs: number;
    xs: number;
    s: number;
    m: number;
    l: number;
    xl: number;
    xxl: number;
    page: number;
}
export const SP: Spacing = {
    xxs: 2,
    xs: 4,
    s: 8,
    m: 12,
    l: 16,
    xl: 20,
    xxl: 28,
    page: 16,
};
/** 圆角（vp）。鸿蒙 7 空间美学偏大圆角。 */
export interface Radius {
    s: number;
    m: number;
    l: number;
    xl: number;
    card: number;
    pill: number;
}
export const RAD: Radius = {
    s: 10,
    m: 14,
    l: 18,
    xl: 24,
    /** ★ fix133（用户：「卡片圆角均调整为与台账记录卡片一致」）：台账记录卡用 RAD.m(14)，
     *  全站卡片级容器统一到 14 —— RAD.card 从 24 改 14（所有引用点都是卡片容器，无例外）。 */
    card: 14,
    pill: 999,
};
/** 字号（fp）与行高倍数。 */
export interface FontScale {
    hero: number;
    h1: number;
    h2: number;
    h3: number;
    body: number;
    sub: number;
    cap: number;
}
export const FS: FontScale = {
    hero: 34,
    h1: 26,
    h2: 20,
    h3: 17,
    body: 15,
    sub: 13,
    cap: 11,
};
/** 动效时长（ms）。统一节奏，避免每个页面各写一套。 */
export interface Motion {
    fast: number;
    base: number;
    slow: number;
    /** 弹簧式回弹（控车成功的光弧、卡片浮起） */
    spring: number;
}
export const MOTION: Motion = {
    fast: 120,
    base: 220,
    slow: 360,
    spring: 520,
};
/** 图标尺寸（vp）。 */
export interface IconSize {
    tab: number;
    grid: number;
    pill: number;
}
/** 车控图标尺寸。 */
export const ICON: IconSize = {
    tab: 22,
    grid: 26,
    pill: 14,
};

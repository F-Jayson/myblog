import {
	ArrowLeftRight,
	Binary,
	Braces,
	CaseSensitive,
	Clock3,
	FileCode2,
	Fingerprint,
	Github,
	Hash,
	Highlighter,
	KeyRound,
	Link2,
	Palette,
	Pipette,
	ScanSearch,
	Type,
	Workflow,
	type LucideIcon,
} from "lucide-react";

export type ToolItem = { id: string; title: string; description: string; icon: LucideIcon };

// [P1-7] 工具清单单独成模块：路由外壳（App.tsx 的 pageHeroTitle）只需要按 id 查标题，
// 如果从 ToolsPage 静态导入整张表，就会把工具页及其依赖（代码高亮、PlantUML、GitHub 加速）
// 一起拖进首屏入口包。放在这里让外壳只依赖图标 + 常量。
export const DEV_TOOLS: ToolItem[] = [
	{ id: "picker", title: "屏幕取色", description: "从页面上吸取颜色，并立刻看到 HEX、RGB、HSL 和 HSV。", icon: Pipette },
	{ id: "color", title: "颜色转换", description: "在 HEX、RGB、HSL、HSV 之间互相转换，也支持常见颜色名。", icon: Palette },
	{ id: "base64", title: "Base64", description: "编码或解码 UTF-8 文本。文件在本地转换，不超过 2MB。", icon: Binary },
	{ id: "url", title: "URL 编码", description: "对查询参数做编码和解码，也可以保留网址里的分隔符。", icon: Link2 },
	{ id: "json", title: "JSON 格式化", description: "把 JSON 排版成易读的缩进，或压成一行。", icon: Braces },
	{ id: "timestamp", title: "时间戳", description: "Unix 秒、毫秒和本地日期互相转换。", icon: Clock3 },
	{ id: "hash", title: "哈希", description: "计算 SHA-1、SHA-256、SHA-384 和 SHA-512。", icon: Hash },
	{ id: "uuid", title: "UUID", description: "生成随机 UUID，可选去掉连字符或转成大写。", icon: Fingerprint },
	{ id: "radix", title: "进制转换", description: "在 2 到 36 进制之间转换整数。", icon: ArrowLeftRight },
	{ id: "jwt", title: "JWT 解码", description: "查看 JWT 的头部和载荷。只解码，不校验签名。", icon: KeyRound },
	{ id: "text", title: "文本统计", description: "统计字符、词数、行数和 UTF-8 字节数。", icon: Type },
	{ id: "case", title: "大小写转换", description: "转换成大写、小写、驼峰、蛇形或常量命名。", icon: CaseSensitive },
	{ id: "html", title: "HTML 转义", description: "转义或还原 HTML 文本。", icon: FileCode2 },
	{ id: "highlight", title: "代码高亮", description: "识别语言并高亮代码，复制到 Word 时使用浅色斑马纹。", icon: Highlighter },
	{ id: "puml", title: "PlantUML 绘图", description: "粘贴 PlantUML 代码即时出图，可复制图片或导出 PNG / SVG。", icon: Workflow },
	{ id: "github", title: "GitHub 加速下载", description: "粘贴 GitHub 安装包或仓库地址，由加速节点直传下载或生成 clone 命令。", icon: Github },
	{ id: "llm-fingerprint", title: "大模型指纹检测", description: "让模型生成随机整数序列，与参考指纹库比对，查看它最像哪些已收录的模型。", icon: ScanSearch },
];

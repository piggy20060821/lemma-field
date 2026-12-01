# 真实 mathlib4 语料的独立 HTTP 验收

2026-12-01 在独立临时库中运行了正式发布 Worker 和项目自带 HTTP 服务。十万条目录记录中，99,994 条取自真实 mathlib4 的 theorem/lemma，另有 6 条项目内置记录。8 并发混合读取实测每秒 **5,553.69** 次，p95 **2.8165 ms**。

| 精确目录总数 | mathlib4 / 内置 | HTTP 请求/秒 | p50 ms | p95 ms | p99 ms | 服务独立进程峰值 RSS MiB |
|---|---|---:|---:|---:|---:|---:|
| 10,000 | 9,994 / 6 | 7,289.28 | 0.8245 | 2.1931 | 3.3380 | 111.11 |
| 100,000 | 99,994 / 6 | 5,553.69 | 1.1794 | 2.8165 | 4.6198 | 110.98 |

## 语料来源与抽样

使用 Ryan Hsiang 发布的 LeanDojo Benchmark 4 v2（Lean v4.19.0），其元数据将 mathlib4 固定在 `c44e0c8ee63ca166450922a373c7409c5d26b00b`。Zenodo 公布的归档 MD5 为 `1c7c4727e6d94ba79994408efe5f73dd`，下载文件校验一致。另独立计算归档 SHA-256 为 `04ea2a858977db32d53ccdf7b51f0a5e0d505418d57d96c945914ff75886228c`。数据集标为 CC BY 4.0。本目录只交付脚本和测量结果。[Zenodo 数据集及校验值](https://zenodo.org/records/15382959) · [版本 DOI](https://doi.org/10.5281/zenodo.15382959) · [上游 mathlib4 提交](https://github.com/leanprover-community/mathlib4/tree/c44e0c8ee63ca166450922a373c7409c5d26b00b)

从 corpus.jsonl 扫描 Mathlib/ 下 191,176 条 premise，要求声明头明确使用 theorem 或 lemma，声明头的名称须与记录的全限定名一致或是其带点分隔的后缀。解析器跳过私有声明和无法确认的复杂语法，以全限定名去重，排除 1 个有冲突的名字，得到 **138,601 个不同声明**。该数字是本次保守过滤的结果。按 SHA-256(固定盐 + NUL + 全限定名) 排序，分别取前 9,994 与 99,994 项。两档覆盖 3,239 和 5,388 个 mathlib4 文件。JSON 记录了盐、行编码、每档 theorem/lemma 数及逐行计算的 SHA-256。[机器结果](results.json)

索引保存源数据中的名称、文件和原始命令文本，使用生产服务的检索文本生成函数，并明确标记为 metadata-only。整个测试没有执行所下载的 Lean 代码。证明验证、结构等价、真实依赖图及远程部署延迟均未在本项测量。

## 测量口径

测试机为 Apple M3，8 个逻辑 CPU、24 GiB、macOS 26.5 arm64，Node v22.16.0，SQLite 3.49.1。正式 Worker SHA-256 为 `2108859cdd1eedbd8b2b849752975b86aa8c446232f7062a21abfbfee9213f62`。每档对私有 SQLite 执行 ANALYZE，另开服务进程，在 127.0.0.1 通过真实 HTTP GET 读出并解析 JSON。峰值 RSS 取 Node 在服务进程退出时报告的历史最大值。两档分别启新服务。每档测量一次，操作系统文件缓存为热缓存。

查询集合由按 ID 读取、按完整声明名匹配、固定高频词 group 全文检索、变化的无匹配检索、游标分页、增量事件读取组成。每种先预热 48 次，串行测 512 次，再用 8 并发轮转六种查询共 1,024 次。HTTP 延时覆盖发送请求至解析完整 JSON，吞吐包括结果断言。按 ID 和按全名的查询均检查正确目标，分位数取最近秩。每个查询类别的分位数、最大值、吞吐与挂钟时间见 JSON。与项目其他基准的查询混合不同，请按此工作负载解释数值。

## 复跑

需要 Python 3、curl、支持本项目的 Node 22.13+、已安装依赖和构建完毕的 Lemmafield 项目。本例假设当前路径为项目根目录，脚本放在 audits/mathlib-evaluation。其他目录布局可相应改动脚本路径。

```sh
npm ci
npm run build
BENCH_DIR="$(mktemp -d)"
python3 audits/mathlib-evaluation/prepare.py "$BENCH_DIR"
node audits/mathlib-evaluation/run.mjs . "$BENCH_DIR" "$BENCH_DIR/results.json"
```

prepare.py 会按 DOI 版本的固定下载地址获取归档并校验；已有归档可传入 `--archive FILE`。run.mjs 会为每档创建独立测试库和本地服务，完成后清除测试库。临时目录下的归档和提取数据留给复核者自行管理。

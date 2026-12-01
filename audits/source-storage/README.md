# 真实 Lean 源码的 SQLite 对象存储复验

从 mathlib4 的固定提交选择 **1,024 个完整模块**，每个模块再单独取出一个有 LeanDojo 证明轨迹的完整 theorem/lemma 声明，包含其证明正文。用 Lemmafield 实际的 `putObject`、`readObject`、SQLite 适配器及迁移，在独立数据库中写入 **2,048 个 SHA-256 内容对象**。重复插入后仍为 2,048 行；关闭再打开数据库，两次完整读回均通过哈希检查和逐字节比对。公开目录表保持 0 行。

## 来源和抽样

- 官方 mathlib4 提交为 `c44e0c8ee63ca166450922a373c7409c5d26b00b`，Git 树为 `fdf252e589fb338709bf537ba48ce79a78cbe5e9`。官方 tar.gz 下载实测 SHA-256 为 `9fce64f31ba5612df46871eee8b4581c81c120604deb08cc35fa9f0fb543a425`。脚本核对提交指向的 tree 和逐路径 Git blob 哈希，完整文件来自该归档。[mathlib4 原始提交](https://github.com/leanprover-community/mathlib4/commit/c44e0c8ee63ca166450922a373c7409c5d26b00b)
- 定理区间来自 Ryan Hsiang 发布的 LeanDojo Benchmark 4 v2 的 random/test 和 random/val。仅保留指向同一仓库与提交、最后一个 tactic 的状态为 no goals、声明起止行列能在完整文件核实、具有匹配的 theorem/lemma 名称和 tactic 证明的样本。实际字节取自官方 mathlib4 完整文件。1,219 个模块符合这些筛选；按固定盐对路径及名字作哈希排序，每模块选一个，再取前 1,024 个模块。未在本项实验中重新编译这些证明。[LeanDojo 版本 DOI](https://doi.org/10.5281/zenodo.15382959)
- 完整模块和单个声明有内容重叠。2,048 指数据库中的不同内容对象；证明条目数为 1,024。完整声明的字节范围从声明首字符到 LeanDojo 提供的末尾，不包含下一行换行。清单列出每个路径、Git blob、定理名称、起止行列、两种对象大小与 SHA-256。[逐项清单](manifest.json)

## 结果

| 项目 | 实测 |
|---|---:|
| 完整模块字节 | 21,870,270 |
| 额外单存的完整声明字节 | 422,453 |
| objects 内唯一原文总字节 | 22,292,723 |
| 空项目数据库字节 | 204,800 |
| 写入且截断 WAL 后的数据库字节 | 24,805,376 |
| 数据库增长字节 | 24,600,576 |
| 打开数据库前测量进程 RSS | 47.50 MiB |
| 测量进程历史峰值 RSS | 84.48 MiB |

| 单对象操作，2,048 次 | p50 ms | p95 ms | p99 ms |
|---|---:|---:|---:|
| 首次写入，含单对象事务提交 | 0.0713 | 0.1440 | 0.2107 |
| 原样重复写入 | 0.0285 | 0.0600 | 0.0764 |
| 重开连接后读取并计算 SHA-256 | 0.0370 | 0.1376 | 0.2155 |
| 第二轮热读并计算 SHA-256 | 0.0365 | 0.1384 | 0.2155 |

测试机为 Apple M3、24 GiB、macOS arm64 (Darwin 25.5.0)，Node v22.16.0、SQLite 3.49.1。测试使用单进程串行点读写，每轮以确定性散列顺序访问；SQLite 连接重开，操作系统文件缓存保留。热读 p95 按完整模块和逐定理声明分别为 0.1614 和 0.0395 ms。延时包含取得完整文本、还原 UTF-8 和计算 SHA-256。计时窗口结束后再与源文件逐字节比较；JSON 中整轮耗时包含这一步及读取对照文件。写入前的读取源文件和 SHA 校验不计入单对象提交延时。峰值内存包含适配器、测试器、清单及 JavaScript 运行时。[完整结果](results.json)

每个模块和声明在真实原始提交中只取一次。此实验未导入研究目录、未重跑 Lean comparator，也未通过 HTTP、托管 D1 或网络测量读写。单对象耗时只适用于当前本地样本与缓存设置，不能推导出百万份认证证明的存储性能。

## 复跑

需要 Python 3、curl、Node 22.16 和项目对应 git checkout。此次运行的三个存储实现文件均与结果中记录的项目提交 `d05adbe9bcac664dd72deda4dcc2d469120c4cda` 一致。脚本加载实际对象读写导出；未使用的网站素材虚拟模块仅提供空绑定。以下假设当前路径为本专项脚本所在目录。

```sh
WORK="$(mktemp -d)"
python3 prepare.py "$WORK" "$WORK/manifest.json"
node run.mjs /path/to/lemma-field "$WORK" "$WORK/manifest.json" "$WORK/results.json"
```

已有固定 Zenodo 归档可传 `--dojo-archive FILE`。每次 run 在工作目录下新建独立库。公开文件只含清单、散列、脚本和统计；下载归档、源代码正文与测试库均留在私有工作目录。

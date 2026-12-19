# #01 大客流风险识别与预警辅助平台（端侧离线工程版）

> 统一平台总控与多视角评测仓库：[saig-workbench](https://github.com/vvsherryvv/saig-workbench) ｜ 支持 12 路全天候监控视频流（含 C10–C12 雨雪天气）实时抽帧接入（CUHK Mall + Intel IoT DevKit）与内网 RTSP 无缝切换。

## 工程研发路线：场景 → 选型 → 多视角评测 → 实测指标

### 1. 公安端侧与多视角场景建模
- **业务场景**：武汉江岸巴公房子、黎黄陂路节假日高空斜俯拍枪机（架设 4.5–6.5m，俯角 30°–40°），单帧可达数百人、头肩严重遮挡，要求 **100% 内网离线、单图 ≤1s、计数误差 ≤10%、零人脸与身份识别**。
- **实时视频接入**：已接入统一工作台「📹 多视角监控墙」（[saig-workbench](https://github.com/vvsherryvv/saig-workbench)），支持直接选择 **C01（CUHK Mall 真实固定高空监控视频流）** 等 4 个点位实时抽帧分析，也支持上传本地 MP4 自动 2 FPS 抽帧。

### 2. 技术栈选型依据（为何选 DM-Count 密度回归而非 YOLO 检测）
我们在同一套公开监控测试集上横向对比了 **密度图回归（DM-Count SHB/QNRF）** 与最新一代端侧目标检测器（**YOLO26m / YOLO11m**）：

| 候选方案 | 算法范式 | ShanghaiTech B MAE | **平均误差 MAPE** | ≤10% 达标率 | CUHK Mall MAE | 端侧 P50 / P95 (MPS) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **DM-Count (SHB)** | 密度图回归 | **5.79** | **5.45%** | **82.5%** | 9.80 | 66.8 / 67.5 ms |
| **DM-Count (QNRF)** | 密度图回归 | 12.17 | **8.96%** | 60.0% | **3.70** | 66.9 / 67.4 ms |
| YOLO26m (NMS-Free) | 目标检测 | 83.12 | 58.94% | 7.5% | 11.23 | 39.3 / 41.1 ms |
| YOLO11m | 目标检测 | 82.22 | 56.78% | 12.5% | 9.67 | 39.9 / 46.6 ms |

- **选型结论**：高空拥挤视角下，即便最新 `YOLO26m` 也会因重度遮挡导致 **>58%** 漏计；`DM-Count` 密度图积分不仅把街道误差压至 **5.45%（≤10% 达标）**、提供通用 `QNRF`（室内通道 MAE 3.70）与街景 `SHB` 双权重切换，而且**不输出人脸或个体特征**，从架构层杜绝隐私红线风险。
- **评测复现**：在总控仓库执行 `cd workbench && make eval` 即可在 **ShanghaiTech Part B（学术公开）+ CUHK Mall（学术公开）** 上一键复现上表，雨雾退化测试执行 `PYTHONPATH=. python scripts/weather_test.py`（模拟雾化图平均误差由 54.49% 降至 5.11%）。


### 4. 工程目录结构与自动化验证
- **声明式配置**：[`configs/edge_config.yaml`](configs/edge_config.yaml)（集中管理模型、阈值与合规红线）
- **架构与选型文档**：[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)（含 Mermaid 架构图、ADR 选型记录与端侧实测指标）
- **自动化测试与 CI**：[`tests/`](tests/) + [`.github/workflows/ci.yml`](.github/workflows/ci.yml) + [`Makefile`](Makefile) + [`pyproject.toml`](pyproject.toml)，执行 `make check` 一键完成语法检查、合规红线校验与端侧接口测试
- **全天候监控流**：已接入总控工作台 **12 路 3 秒循环监控流**（`C01–C09` 对应 `#01–#09` 阳性样例流 + `C10–C12` 雨雾/大雪恶劣天气流），支持内网 `rtsp://` 零代码替换

```text
crowd-risk-guard/
├── .github/workflows/ci.yml   # GitHub Actions 语法与合规红线 CI
├── app/                       # FastAPI 端侧服务与 DM-Count 密度回归引擎
├── configs/edge_config.yaml   # 模型、四级预警阈值与合规红线配置
├── docs/ARCHITECTURE.md       # 端侧架构图、ADR 选型与实测指标
├── models/README.md           # DM-Count (SHB/QNRF) 模型清单与许可说明
├── sample_data/               # 公开数据集与合规雨雪演练样图
├── scripts/                   # 离线评测与雨雾对比度退化测试脚本
├── static/                    # 零外部 CDN 值班界面
├── tests/                     # API、阈值校验与合规自动化测试
├── Dockerfile                 # 端侧容器镜像定义
├── Makefile                   # make run / lint / test / check
└── pyproject.toml             # 项目元数据与 pytest 配置
```

---

## 大雪演练

选择「大雪步行街 · 人群密度」，默认使用 DM-Count QNRF。大雪模式将推理长边限制为 800 像素，融合原方向与水平翻转的密度图，避免拉伸对比度放大雪花。可在顶部切回原图。远处小目标可能漏计，近段和远段的面积为演示假设。雪景为 AI 生成，无人工标注，不能据此计算准确率。

[查看雪景截图](deliverables/雪景演练.png)

## 雨雾增强与视频测试

选择「低能见度测试」自动开启增强，顶部可对照两次识别。清晰图建议关闭。演示图为 AI 合成，没有人工真值。现场换图请重新校准区域和门线。上传本地视频后，浏览器从前 30 秒每隔 0.5 秒提取一张图片，长边最多 1920 像素。只向本机服务提交图片，结束后可导出逐帧 CSV。抽帧可能漏掉快速事件。

采用 DM-Count SHB。增强时恢复对比度，平均原方向和水平翻转后映射回原坐标的两张密度图。
从 ShanghaiTech Part B 测试集按文件名排序等距取 30 张，按图平均相对误差越低越好。清晰图 4.89% → 6.51%，模拟雾化图 54.49% → 5.11%。雾化增强后引擎耗时中位数 245 ms，不含门线跟踪。观测不足 1 分钟时不外推短时变化。

在项目目录激活环境，准备好 data_cache 中对应公开数据后运行 `PYTHONPATH=. python scripts/weather_test.py`。同一批图按原图 35% 加 RGB(230,230,230) 65% 模拟均匀雾化，比较增强关闭和开启。结果只反映此项对比度测试，不能代表真实雨雪、遮挡或未知视频。耗时为本机 MPS 测量，不含浏览器解码和网络。

[查看雨雾演示截图](deliverables/雨雾增强.png)


面向江岸区重点街区（巴公房子、黎黄陂路）节假日与活动日大客流场景的**纯图片、100% 本地离线**风险识别与预警辅助原型系统。

## 合规与安全红线设计

1. **零人脸识别 / 零身份信息**：系统仅运行人群密度图回归（DM-Count）与纯坐标行人质心提取，不加载任何人脸检测、人脸识别、ReID 或身份比对模块，不输出也不存储任何个人身份特征。
2. **严格辅助提示与人工复核制**：所有蓝/黄/橙/红预警均明确标注“辅助提示 · 待人工复核”，内置**人工复核确认台账**（支持确认提示 / 转人工现场核查 / 标注误报及留痕备注），系统不作自动定性、不作自动处置。
3. **100% 本地离线运行**：所有模型权重（`models/`）、前端静态资源（`static/`，无外部 CDN）与演练数据均本地化打包，运行时强制 `ULTRALYTICS_OFFLINE=1`，不向任何第三方云端接口上传图片。

---

## 核心功能一览

- **划定区域实时人数统计（多边形 ROI）**：支持在画布上交互绘制/删除任意多边形监测区、实时修改区域面积（㎡），基于 2D 密度图积分精准计算每个区域人数与密度（人/㎡）。
- **出入口进出人数统计（虚拟绊线）**：支持自定义出入口检测线与进/出方向；单图模式统计门区缓冲带内外侧人数，连续帧/批量多图模式通过纯坐标匈牙利匹配统计跨帧**进入 / 离开 / 净流入**人数。
- **高对比人群密度热力图**：基于平滑 2D 密度图与感知增强 TURBO 色带叠加，低密区域透明不遮挡底图，支持透明度滑块、匿名点位与围栏图层独立开关。
- **蓝 / 黄 / 橙 / 红四级预警（阈值实时可配）**：支持“按密度（人/㎡）”与“按区域人数（人）”双模式，界面即时修改四级阈值（强制校验 `蓝 ≤ 黄 ≤ 橙 ≤ 红`），5ms 内重算全看板状态与区域着色。
- **未来 10 分钟人数趋势预测**：基于历史观测序列与出入口净流入速率进行阻尼加权趋势拟合，输出未来 +2/+4/+6/+8/+10 分钟预测曲线、置信区间、橙/红参考线及预计触达预警阈值倒计时（ETA）。
- **导师现场换图即测**：支持一键上传或直接拖拽单张/多张本地图片到画布即刻离线推理，并支持填入公开集真值（GT）实时计算误差百分比。

---

## 硬件与运行环境要求

| 档位 | 硬件配置 | 单图平均处理耗时 | 说明 |
| :--- | :--- | :---: | :--- |
| **推荐配置（实测环境）** | Apple Silicon（M1/M2/M3/M4，16GB+ 内存，MPS 加速）或 NVIDIA GPU（≥4GB 显存，CUDA） | **~110–165 ms** | 远低于 1 秒验收线，支持流畅连续帧演练 |
| **最低配置（纯 CPU）** | x86_64 / ARM64 4 核 CPU，8GB 内存 | ~450–850 ms | 自动回退至 PyTorch CPU 推理，无需独立显卡 |
| **磁盘空间** | 约 1.5 GB（含 Python 虚拟环境与本地模型权重 `models/` 285 MB） | — | 完整离线运行无额外下载 |

- **操作系统**：macOS 13+ / Linux (Ubuntu 20.04+) / Windows 10+（或任意支持 Docker 的主机）
- **Python 版本**：Python 3.10 – 3.12

---

## 快速启动（本地一键运行）

### 方式一：直接使用已配置好的本地环境（推荐）

```bash
cd crowd-risk-guard
./start.sh
```

启动后在浏览器访问：**`http://127.0.0.1:8010`**（默认端口 `8010`，可通过 `PORT=8080 ./start.sh` 修改）。

### 方式二：从零创建离线 Python 环境

```bash
cd crowd-risk-guard
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
./start.sh
```

> **离线迁移说明**：将整个 `crowd-risk-guard/` 目录（含 `models/DM-Count_QNRF.pth`、`models/DM-Count_SHB.pth`、`models/DM-Count_SHA.pth`、`models/yolo11m.pt` 及 `sample_data/`）拷贝至内网/断网机器即可直接运行，**无需联网下载任何模型或前端资源**。

### 方式三：Docker 本地镜像部署

```bash
cd crowd-risk-guard
docker build -t crowd-risk-guard:local .
docker run --rm -p 8010:8010 --network host crowd-risk-guard:local
```

（断网验收时可使用 `docker save crowd-risk-guard:local -o crowd-risk-guard.tar` 导出离线镜像包。）

---

## 自测与验收命令

```bash
# 1. 运行端到端自动化验收测试（准确率 ≤10%、单图耗时 ≤1s、四级阈值、越线统计、趋势预测、合规红线）
cd crowd-risk-guard
.venv/bin/pytest -v

# 2. 复现公开数据集大样本精度与速度基准评测（需 data_cache/ 中的原始公开集）
.venv/bin/python scripts/benchmark.py
```

---

## 目录结构

```text
crowd-risk-guard/
├── app/
│   ├── engine.py            # 离线视觉引擎（DM-Count 密度图、ROI 积分、热力图、匿名越线、10 分钟趋势）
│   └── main.py              # FastAPI 离线服务（分析、毫秒重算、场景接口、人工复核台账）
├── static/                  # 100% 本地前端看板（无任何外链/CDN）
│   ├── index.html
│   ├── styles.css
│   └── app.js
├── models/                  # 本地离线权重（DM-Count QNRF/SHB/SHA + YOLO11m）
├── sample_data/             # 精选公开数据集演练样例与 manifest.json
├── deliverables/
│   ├── 一页说明_模型许可证与准确率自测.md
│   └── screenshots/         # 5 张关键验收截图
├── tests/test_api.py        # 端到端自动化验证测试
├── scripts/benchmark.py     # 公开数据集精度与速度基准脚本
├── start.sh                 # 一键离线启动脚本
├── requirements.txt         # Python 依赖清单
└── Dockerfile               # 本地容器镜像构建文件
```

---

## 一页交付说明与 5 张关键截图

- 📄 **一页说明（模型、许可证、准确率自测结果与 5 分钟演示脚本）**：[`deliverables/一页说明_模型许可证与准确率自测.md`](deliverables/一页说明_模型许可证与准确率自测.md)
- 🎞️ **10 秒公开数据集连续测试视频**：[`deliverables/test_crowd_10s_cuhk_mall.mp4`](deliverables/test_crowd_10s_cuhk_mall.mp4)
- 📦 **首次拉取本仓库下载本地离线权重**：`./scripts/download_models.sh`（完成后即可断网 100% 离线运行）

### 关键界面截图

| 1. 街景大客流热力图与双区域计数（误差 4.5% / 170ms） | 2. 四级阈值实时调整触发红色预警 |
| :---: | :---: |
| ![图1](deliverables/screenshots/01_bagong_street_orange_heatmap.png) | ![图2](deliverables/screenshots/02_threshold_reconfig_red_alert.png) |

| 3. 连续时序出入口进出统计与未来 10 分钟趋势预测 | 4. 500+ 人极密压力测试（误差 0.66% / 142ms） |
| :---: | :---: |
| ![图3](deliverables/screenshots/03_lihuangpi_sequence_gate_forecast.png) | ![图4](deliverables/screenshots/04_dense_crowd_stress_test.png) |

**5. 人工复核确认台账与合规红线保障**：

![图5](deliverables/screenshots/05_human_review_compliance_audit.png)

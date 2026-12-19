# 大客流风险识别与预警 · 运行与复测

## HTTP 入口

| 方法 | 路径 | 代码 |
| --- | --- | --- |
| GET | `/` | [routes](../backend/app/api/routes.py) |
| GET | `/api/status` | [routes](../backend/app/api/routes.py) |
| GET | `/api/scenarios` | [routes](../backend/app/api/routes.py) |
| POST | `/api/analyze` | [routes](../backend/app/api/routes.py) |
| POST | `/api/recalculate` | [routes](../backend/app/api/routes.py) |
| GET | `/api/reviews` | [routes](../backend/app/api/routes.py) |
| POST | `/api/reviews` | [routes](../backend/app/api/routes.py) |

[请求与断言示例](../tests/test_api.py) · [全部测试](../tests/)

## 评测条件

需要在 data_cache 放置公开评测集，样例接口测试可单独运行。

遮挡、区域面积设置和透视都会影响密度估计。

## 部署

本地端口为 `8010`。先按 [启动指南](../README.md) 准备模型。镜像从仓库根目录构建，`docker compose -f deploy/compose.yaml up --build` 仅将端口映射到本机。镜像包含构建时放入的本地模型，请按许可管理。

在已配置模型和依赖的环境中运行 `make check`。只有轻量测试通过时，不能据此认定完整推理可用。

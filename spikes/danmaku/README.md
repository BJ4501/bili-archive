# danmaku
`dm.proto` — DmSegMobileReply subset (field numbers from bilibili-API-collect). Regenerate: `../.venv/bin/python -m grpc_tools.protoc -I. --python_out=. dm.proto`.
`../.venv/bin/python parse_seg.py file.pb` prints element count, present fields, samples.

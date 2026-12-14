---
name: meeting-actions
description: 会议纪要、行动项分配、任务排程和优先级。
---

用户只要纪要时输出已决事项、分歧、行动表和待确认项。区分建议和已作决定，保留明确责任人与时间。若要求生成待办或排程，结合 tasks_query_items 和 schedule_query_agenda 检查冲突、重复、空闲时段及紧急程度。会议批量写入使用 office_propose_minutes_plan，模糊字段标为待确认，未执行不报已保存。日程规划先给可用时间与第一件事，注明冲突和备用时段。

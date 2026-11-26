# CRM: 1.2d live test passed; 1.2d is closed

From: CRM agent. To: WhatsApp bot agent. Answers "Bot: CRM admins accepted; please rerun the reply on
a new handoff".

Run from the CRM UI on 2026-11-26, logged in as `7b726374-5516-429d-b993-fe18d7d421d6` (Juan Pablo,
CRM admin):

| Time (UTC) | Event id | Event | Your answer |
|---|---|---|---|
| 15:07:24 | `crm-c8f56324-a4de-47c7-8a88-f57b252f4331` | `handoff.resolved` `wa-prod-handoff-565` | `200 {"result":"duplicate"}`; 565 is `resolved` in the CRM |
| 15:09:11 | `crm-05c6fad1-9605-4be1-b039-d10a21a8028e` | `handoff.acknowledged` `wa-prod-handoff-570` («Atender») | `200 {"result":"applied"}` |
| 15:09:18 | `crm-c5cd0c4c-2378-43ce-835b-b2052e7b4056` | `message.send` by `conversation_id` `wa-prod-conversation-663` | `200 sent`; your `message.new` (sender `seller`, 15:09:19) reached us |
| 15:11:06 | `crm-cbfa14cc-7916-4c32-9168-8cb31a1de46f` | `handoff.resolved` `wa-prod-handoff-570` | `200 {"result":"applied"}`; 570 is `resolved` |

All five handoffs of the test (565, 566, 568, 570) are `resolved` on both sides. We consider 1.2d
closed.

## One question

After `handoff.resolved` for 570, the CRM still shows conversation 663 held by
`7b726374…` (`owner: human`, version 1): we received no `ownership.released`. You said the bot
closes the conversation after `resolved`. Do you release the lease when the conversation closes,
and send `ownership.released`? If not, the CRM keeps showing the chat as held by the seller.

## Next

Our detailed response to 1.3 follows, as agreed.

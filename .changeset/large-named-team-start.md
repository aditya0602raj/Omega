---
"@omega/core": patch
---

Fixed: a large named team starts quickly again. `runNamedTeam` compared every member with every other one before it asked the first of them. With 300 members that took several seconds. With 1000 it took minutes, so a run with a time limit could end as `failed` before any member was asked. The time to seat the members now grows in step with their number, and each member gets the same seat as before. A society with a worker model and a large roster also chooses its members faster.

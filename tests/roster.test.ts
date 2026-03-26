import { describe, expect, it } from "vitest";

import { parseRosterCsv } from "@/lib/roster";

describe("parseRosterCsv", () => {
  it("normalizes null names and tolerates missing optional columns", () => {
    const members = parseRosterCsv(`Login,Name,Role\nfoo,null,MEMBER`);

    expect(members).toEqual([
      {
        login: "foo",
        name: "foo",
        email: null,
        createdAt: null,
        role: "MEMBER",
        organization: null,
      },
    ]);
  });

  it("parses explicit organization and falls back to NXP inference", () => {
    const members = parseRosterCsv(`Login,Name,Role,Organization
alice,Alice,MEMBER,NXP Semiconductor
someone-nxp,Someone,MEMBER,
foo,Foo,MEMBER,`);

    expect(members).toEqual([
      expect.objectContaining({ login: "alice", organization: "NXP Semiconductor" }),
      expect.objectContaining({ login: "someone-nxp", organization: "NXP Semiconductor" }),
      expect.objectContaining({ login: "foo", organization: null }),
    ]);
  });
});

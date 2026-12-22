import type { Meta, StoryObj } from "@storybook/react";
import { ShareRow } from "@/components/composed/share-row";

// The Sheet's max-w-sm width, where the row used to overflow (#1776).
const meta = {
  title: "Composed/ShareRow",
  component: ShareRow,
  tags: ["autodocs"],
  args: { role: "viewer", onRoleChange: () => {}, onRemove: () => {} },
  decorators: [
    (Story) => (
      <div className="w-96">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ShareRow>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: { name: "Carol", email: "carol@example.com" },
};

export const LongNameAndEmail: Story = {
  args: {
    name: "Alexandra Montgomery-Fitzgerald",
    email: "alexandra.montgomery-fitzgerald@neoboard.local",
  },
};

export const EditorWithNoEffect: Story = {
  args: {
    name: "Carol",
    email: "carol@example.com",
    role: "editor",
    note: "Editor has no effect — this user’s Reader role blocks writes.",
  },
};

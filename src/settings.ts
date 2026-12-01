import { type App, PluginSettingTab, Setting } from "obsidian";
import type GraphTreePlugin from "./main";
import {
  DEFAULT_IGNORED_FOLDERS,
  parseIgnoredFoldersInput,
} from "./domain/paths";

export interface GraphTreeSettings {
  ignoredFolders: string[];
}

export const DEFAULT_SETTINGS: GraphTreeSettings = {
  ignoredFolders: [],
};

export class GraphTreeSettingTab extends PluginSettingTab {
  private readonly plugin: GraphTreePlugin;

  constructor(app: App, plugin: GraphTreePlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName("Ignored folders")
      .setDesc(
        `One vault-relative folder path per line (e.g. Templates or Archive/Old). ` +
          `Subfolders are ignored automatically. Always ignored by default: ${DEFAULT_IGNORED_FOLDERS.join(", ")}.`,
      )
      .addTextArea((text) => {
        text
          .setPlaceholder("Templates\nArchive/Old")
          .setValue(this.plugin.settings.ignoredFolders.join("\n"))
          .onChange(async (value) => {
            this.plugin.settings.ignoredFolders = parseIgnoredFoldersInput(value);
            await this.plugin.saveSettings();
          });
        text.inputEl.rows = 6;
        text.inputEl.cols = 40;
      });
  }
}

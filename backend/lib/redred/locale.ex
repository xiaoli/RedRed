defmodule RedRed.Locale do
  def text("zh-CN", _english, chinese), do: chinese
  def text(_locale, english, _chinese), do: english
end

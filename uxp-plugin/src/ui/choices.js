// A row of options of which one is chosen. Used instead of sp-picker: in Photoshop 26.5 its popup
// only reacted to the keyboard, clicks on its items were lost.
function createChoices(element, onChange) {
  let options = []; // { value, label, disabled }
  let chosen = null;

  function draw() {
    element.innerHTML = "";
    for (const option of options) {
      const item = document.createElement("div");
      item.className = ["choice", option.value === chosen && "chosen", option.disabled && "disabled"].filter(Boolean).join(" ");
      item.textContent = option.label;
      if (!option.disabled) {
        item.addEventListener("click", () => {
          if (option.value === chosen) return;
          chosen = option.value;
          draw();
          onChange();
        });
      }
      element.appendChild(item);
    }
  }

  return {
    get value() {
      return chosen;
    },
    // Does not call onChange.
    set value(value) {
      chosen = value;
      draw();
    },
    setOptions(list) {
      options = list;
      draw();
    },
  };
}

module.exports = { createChoices };

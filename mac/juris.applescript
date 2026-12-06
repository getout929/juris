on run
	set res to (POSIX path of (path to me)) & "Contents/Resources/"
	try
		do shell script "zsh " & quoted form of (res & "launch.sh")
	on error errMsg number n
		if n is 3 then
			display dialog "Node.js n'est pas installé. Va sur nodejs.org et installe la version LTS (étape 1 de la notice)." buttons {"OK"} default button 1 with icon caution
		else if n is 4 then
			display dialog "Claude Code n'est pas installé (étape 2 de la notice)." buttons {"OK"} default button 1 with icon caution
		else
			display dialog "juris n'a pas pu démarrer. Préviens la personne qui t'a installé juris (détail : " & errMsg & ")." buttons {"OK"} default button 1 with icon caution
		end if
		return
	end try
	try
		do shell script "open -Ra 'Google Chrome' && open -na 'Google Chrome' --args --app=http://localhost:4321/ --window-size=1320,880"
	on error
		open location "http://localhost:4321/"
	end try
end run

package postgres


func (n *Noop) CreateUser(context.Context, string, string) (interfaces.User, error) {
	return interfaces.User{}, errors.New("create user not available")
}

func (n *Noop) FindByEmail(context.Context, string) (interfaces.User, string, error) {
	return interfaces.User{}, "", errors.New("find user not available")
}

func (n *Noop) FindByID(context.Context, string) (interfaces.User, error) {
	return interfaces.User{}, errors.New("find user not available")
}
